import { readFileSync } from 'node:fs';
import {
  advanceElectronicsToHorizon,
  analyseElectronicsSnapshot,
  createElectronicsAdvanceSession,
  createElectronicsWorkerElectricalTemplateOwner,
  openDedicatedElectronicsAdvanceSession,
  resetElectronicsTimedState,
  pauseElectronicsTimedState,
  resumeElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as electronicsEngine from '@asa-lab/electronics/engine';
// A public-facade spy misses engine.ts's direct domain binding. The positive
// control below proves this test-only probe observes both real solver paths.
// eslint-disable-next-line @nx/enforce-module-boundaries -- Test-only call-through instrumentation; production imports remain public.
import * as simulationDomain from '../../../../../contexts/electronics/domain/simulation';
import type { SchematicDocument } from '../../api';
import { calculateSimulationPreflight } from '../live-simulation';
import {
  ElectronicsSimulationWorkerClient,
  type ElectronicsSimulationWorkerLike,
} from '../simulation-worker-client';
import {
  evaluateSimulationWorkerRequest,
  evaluateSimulationWorkerRequestBatched,
} from '../simulation-worker-evaluator';
import {
  ELECTRONICS_SIMULATION_ENGINE_REVISION,
  ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
  type ElectronicsSimulationWorkerRequest,
  type ElectronicsSimulationWorkerMessage,
  type ElectronicsSimulationWorkerResponse,
  type SimulationPreflightRequest,
  type SimulationAdvanceRequest,
  type SimulationTimedAdvancePayload,
} from '../simulation-worker-protocol';

const circuit: SchematicDocument = {
  schemaVersion: 4,
  components: [
    { id: 'source', kind: 'source', position: { x: 0, y: 0 }, value: 5 },
    { id: 'resistor', kind: 'resistor', position: { x: 20, y: 0 }, value: 1000 },
  ],
  connections: [
    {
      id: 'positive',
      from: { componentId: 'source', terminal: 'a' },
      to: { componentId: 'resistor', terminal: 'a' },
    },
    {
      id: 'negative',
      from: { componentId: 'resistor', terminal: 'b' },
      to: { componentId: 'source', terminal: 'b' },
    },
  ],
  viewport: { x: 0, y: 0, zoom: 1 },
  simulation: { running: true, maxIterations: 24 },
};

const resistanceCircuit: SchematicDocument = {
  schemaVersion: 4,
  components: [
    {
      id: 'load',
      kind: 'resistor',
      componentTypeId: 'resistor-axial',
      variantId: 'resistor-axial',
      name: 'R1',
      position: { x: 0, y: 0 },
      rotation: 0,
      value: 1_000,
      pinIds: ['lead-1', 'lead-2'],
      stateProperties: { powerRatingWatt: 0.25 },
    },
    {
      id: 'meter',
      kind: 'visual',
      componentTypeId: 'multimeter',
      variantId: 'multimeter',
      name: 'Meter',
      position: { x: 20, y: 0 },
      rotation: 0,
      value: 0,
      pinIds: ['com', 'v-ohm-ma'],
      stateProperties: { measurementMode: 'resistance', meterRange: 'auto' },
    },
  ],
  connections: [
    {
      id: 'red',
      from: { componentId: 'meter', terminal: 'v-ohm-ma' },
      to: { componentId: 'load', terminal: 'lead-1' },
    },
    {
      id: 'black',
      from: { componentId: 'meter', terminal: 'com' },
      to: { componentId: 'load', terminal: 'lead-2' },
    },
  ],
  viewport: { x: 0, y: 0, zoom: 1 },
  simulation: { running: true, maxIterations: 24 },
};

const arduinoCircuit: SchematicDocument = {
  ...circuit,
  components: [
    {
      id: 'uno',
      kind: 'visual',
      componentTypeId: 'arduino-uno',
      pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
      position: { x: 0, y: 0 },
      value: 5,
      stateProperties: {
        arduinoSource: `
          int count = 0;
          void setup() { pinMode(13, OUTPUT); }
          void loop() {
            count++;
            if (count % 2 == 1) { digitalWrite(13, HIGH); } else { digitalWrite(13, LOW); }
            delay(100);
          }
        `,
      },
    },
  ],
  connections: [],
};

const capacitorCircuit: SchematicDocument = {
  ...circuit,
  components: [
    ...circuit.components,
    {
      id: 'capacitor',
      kind: 'visual',
      componentTypeId: 'electrolytic-capacitor',
      pinIds: ['negative', 'positive'],
      position: { x: 40, y: 0 },
      value: 100,
      stateProperties: { initialVoltageVolt: 0, voltageRatingVolt: 25 },
    },
  ],
  connections: [
    circuit.connections[0]!,
    {
      id: 'charge',
      from: { componentId: 'resistor', terminal: 'b' },
      to: { componentId: 'capacitor', terminal: 'positive' },
    },
    {
      id: 'negative',
      from: { componentId: 'capacitor', terminal: 'negative' },
      to: { componentId: 'source', terminal: 'b' },
    },
  ],
};

// The existing benchmark's NPN circuit with one iteration must remain nonconvergent.
const nonconvergentCircuit: SchematicDocument = {
  ...circuit,
  components: [
    circuit.components[0]!,
    { ...circuit.components[1]!, id: 'rb', value: 1000 },
    { ...circuit.components[1]!, id: 'rc', value: 470 },
    {
      id: 'q',
      kind: 'transistor',
      componentTypeId: 'transistor-npn',
      pinIds: ['collector', 'base', 'emitter'],
      position: { x: 40, y: 0 },
      value: 100,
      stateProperties: {
        currentGain: 100,
        baseEmitterVoltage: 0.7,
        saturationVoltage: 0.2,
        maxCollectorCurrent: 0.2,
      },
    },
  ],
  connections: [
    ['bp', 'source', 'a', 'rb', 'a'],
    ['base', 'rb', 'b', 'q', 'base'],
    ['cp', 'source', 'a', 'rc', 'a'],
    ['collector', 'rc', 'b', 'q', 'collector'],
    ['emitter', 'q', 'emitter', 'source', 'b'],
  ].map(([id, from, fromTerminal, to, toTerminal]) => ({
    id: id!,
    from: { componentId: from!, terminal: fromTerminal! },
    to: { componentId: to!, terminal: toTerminal! },
  })),
  simulation: { ...circuit.simulation, maxIterations: 1 },
};

function recoveryCircuit(name: 's3' | 's4-reconstruction'): SchematicDocument {
  return JSON.parse(
    readFileSync(
      new URL(`../../../../../tests/electronics/recovery/${name}.json`, import.meta.url),
      'utf8',
    ),
  ) as SchematicDocument;
}

function preflightRequest(
  requestId = 'preflight-1',
  generationId = 1,
  projectSessionId = 'project-session-a',
): SimulationPreflightRequest {
  return {
    protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
    engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
    requestId,
    generationId,
    projectSessionId,
    kind: 'preflight',
    document: circuit,
  };
}

class FakeWorker implements ElectronicsSimulationWorkerLike {
  onmessage: ((event: MessageEvent<ElectronicsSimulationWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  readonly messages: ElectronicsSimulationWorkerRequest[] = [];
  terminated = false;

  postMessage(message: ElectronicsSimulationWorkerRequest): void {
    this.messages.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  respond(response: ElectronicsSimulationWorkerResponse): void {
    this.onmessage?.({ data: response } as MessageEvent<ElectronicsSimulationWorkerResponse>);
  }

  respondTo(index = this.messages.length - 1): void {
    const request = this.messages[index];
    if (!request || request.kind === 'cancel-generation') throw new Error('No evaluation request.');
    this.respond(evaluateSimulationWorkerRequest(request));
  }

  fail(message: string): void {
    this.onerror?.({ message } as ErrorEvent);
  }
}

describe('ASA Electronics E-OPT-3D Worker boundary', () => {
  afterEach(() => vi.useRealTimers());

  it('runs the actual domain analysis only once for a preflight', () => {
    const analyse = vi.spyOn(simulationDomain, 'analyseCircuit');
    try {
      analyseElectronicsSnapshot(circuit);
      expect(analyse).toHaveBeenCalledTimes(1);
      analyse.mockClear();
      const response = evaluateSimulationWorkerRequest(preflightRequest());
      expect(response.ok).toBe(true);
      expect(analyse).toHaveBeenCalledTimes(1);
      expect(analyse).toHaveBeenCalledWith(circuit, { simulationTimeMs: 0 });
    } finally {
      analyse.mockRestore();
    }
  });

  it.each([
    { name: 'ordinary', document: circuit, status: 'solved' },
    { name: 'Arduino', document: arduinoCircuit, status: 'solved' },
    { name: 'transient capacitor', document: capacitorCircuit, status: 'solved' },
    { name: 'S3', document: recoveryCircuit('s3') },
    { name: 'S4', document: recoveryCircuit('s4-reconstruction') },
    {
      name: 'invalid Arduino program',
      document: {
        ...arduinoCircuit,
        components: arduinoCircuit.components.map((component) => ({
          ...component,
          stateProperties: { arduinoSource: 'void setup() { pinMode(13, OUTPUT);' },
        })),
      },
      status: 'invalid',
    },
    {
      name: 'unsupported component',
      document: {
        ...circuit,
        components: [
          {
            id: 'unknown',
            kind: 'visual',
            componentTypeId: 'unsupported-test-component',
            position: { x: 0, y: 0 },
            value: 0,
          },
        ],
        connections: [],
      } satisfies SchematicDocument,
      status: 'unsupported',
    },
    { name: 'nonconvergent NPN', document: nonconvergentCircuit, status: 'nonconvergent' },
  ])('preserves the complete direct preflight result for $name', ({ name, document, status }) => {
    const expected = calculateSimulationPreflight(document, 0);
    if (status) expect(expected.status).toBe(status);
    if (name === 'Arduino') expect(expected.controllerState).toBeDefined();
    if (name === 'transient capacitor') expect(expected.transientState).toBeDefined();
    const response = evaluateSimulationWorkerRequest({ ...preflightRequest(), document });

    expect(response.ok).toBe(true);
    if (!response.ok || response.kind !== 'preflight') throw new Error('Missing preflight.');
    expect(response.result).toEqual(expected);
    expect(response.metrics).toMatchObject({
      solverRevision: expected.solverRevision,
      simulationInputDigest: expected.simulationInputDigest,
      topologySignature: expected.topologySignature,
      executionStatus: 'preflight',
    });
  });

  it('preserves non-temporal preflight identity at time zero', () => {
    const stable = analyseElectronicsSnapshot(circuit);
    const expected = calculateSimulationPreflight(circuit, 0);
    const response = evaluateSimulationWorkerRequest(preflightRequest());

    expect(response.ok).toBe(true);
    if (!response.ok || response.kind !== 'preflight') return;
    expect(response.result).toEqual(expected);
    expect(response.metrics).toMatchObject({
      solverRevision: stable.solverRevision,
      simulationInputDigest: stable.simulationInputDigest,
      topologySignature: stable.topologySignature,
      executionStatus: 'preflight',
    });
  });
  it('matches direct canonical timed advance across the Worker boundary', () => {
    const state = resetElectronicsTimedState();
    const direct = advanceElectronicsToHorizon(circuit, {
      requestedHorizonMicroseconds: 100_000,
      state,
    });
    const response = evaluateSimulationWorkerRequest({
      ...preflightRequest('advance-1'),
      kind: 'advance',
      document: circuit,
      state,
      requestedHorizonMicroseconds: 100_000,
    });

    expect(response.ok).toBe(true);
    if (!response.ok || response.kind !== 'advance') return;
    expect(response.advance.executionStatus).toBe(direct.executionStatus);
    expect(response.advance.requestedHorizonMicroseconds).toBe(100_000);
    expect(response.advance.committedHorizonMicroseconds).toBe(direct.committedHorizonMicroseconds);
    expect(response.advance.state).toEqual(direct.state);
    expect(response.advance.result?.current).toBe(direct.observation?.current);
    expect(response.advance.result?.components).toEqual(direct.observation?.components);
    expect(response.advance.result?.status).toBe('solved');
    expect(response.metrics.executionStatus).toBe(direct.executionStatus);
  });
  it('returns passive no-source diagnostics as a ready Worker observation', () => {
    const document = {
      ...resistanceCircuit,
      components: resistanceCircuit.components.map((component) =>
        component.id === 'meter'
          ? {
              ...component,
              stateProperties: { ...component.stateProperties, measurementMode: 'dc-voltage' },
            }
          : component,
      ),
    };
    const response = evaluateSimulationWorkerRequest({
      ...preflightRequest('meter-passive'),
      kind: 'advance',
      document,
      state: resetElectronicsTimedState(),
      requestedHorizonMicroseconds: 100_000,
    });
    expect(response.ok).toBe(true);
    if (!response.ok || response.kind !== 'advance') return;
    expect(response.advance.executionStatus).toBe('ready');
    expect(response.advance.committedHorizonMicroseconds).toBe(100_000);
    expect(response.advance.result?.solved).toBe(false);
    expect(response.advance.result?.status).toBe('invalid');
    expect(response.advance.result?.diagnostics.map((entry) => entry.code)).toContain('no_source');
  });

  it('keeps unpowered resistance measurement valid across the Worker boundary', () => {
    const state = resetElectronicsTimedState();
    const response = evaluateSimulationWorkerRequest({
      ...preflightRequest('meter-resistance'),
      kind: 'advance',
      document: resistanceCircuit,
      state,
      requestedHorizonMicroseconds: 0,
    });
    expect(response.ok).toBe(true);
    if (!response.ok || response.kind !== 'advance') return;
    expect(response.advance.executionStatus, JSON.stringify(response.advance.diagnostics)).toBe(
      'ready',
    );
    expect(response.advance.result?.solved).toBe(true);
    expect(response.advance.result?.status).toBe('solved');
    const meter = response.advance.result?.components.find(
      (entry) => entry.componentId === 'meter',
    );
    expect(meter).toMatchObject({
      measurementMode: 'resistance',
      meterOpenCircuit: false,
      meterExternalPowerPresent: false,
    });
    expect(meter?.measuredValue).toBeCloseTo(1_000, 3);
  });

  it('carries canonical Arduino continuation across successive Worker advances', () => {
    const initial = resetElectronicsTimedState();
    const first = evaluateSimulationWorkerRequest({
      ...preflightRequest('arduino-1'),
      kind: 'advance',
      document: arduinoCircuit,
      state: initial,
      requestedHorizonMicroseconds: 1_000,
    });
    expect(first.ok).toBe(true);
    if (!first.ok || first.kind !== 'advance') return;
    expect(first.advance.executionStatus).toBe('ready');

    const second = evaluateSimulationWorkerRequest({
      ...preflightRequest('arduino-2'),
      kind: 'advance',
      document: arduinoCircuit,
      state: first.advance.state,
      requestedHorizonMicroseconds: 100_000,
    });
    const directSecond = advanceElectronicsToHorizon(arduinoCircuit, {
      state: first.advance.state,
      requestedHorizonMicroseconds: 100_000,
    });
    expect(second.ok).toBe(true);
    if (!second.ok || second.kind !== 'advance') return;
    expect(second.advance.state).toEqual(directSecond.state);
    expect(second.advance.committedHorizonMicroseconds).toBe(100_000);
  });
  it('projects real Serial TX through ready and yielded Worker advances', () => {
    const serialDocument: SchematicDocument = {
      ...arduinoCircuit,
      components: arduinoCircuit.components.map((component) => ({
        ...component,
        stateProperties: {
          ...component.stateProperties,
          arduinoSource:
            'void setup(){Serial.begin(9600);Serial.println("early");}void loop(){while(micros()<5000){}delay(100);}',
        },
      })),
    };
    const ready = evaluateSimulationWorkerRequest({
      ...preflightRequest('serial-ready'),
      kind: 'advance',
      document: serialDocument,
      state: resetElectronicsTimedState(),
      requestedHorizonMicroseconds: 10,
    });
    expect(ready.ok).toBe(true);
    if (!ready.ok || ready.kind !== 'advance') return;
    expect(ready.advance.serial).toEqual([
      expect.objectContaining({
        componentId: 'uno',
        begun: true,
        baudRate: 9600,
        tx: [expect.objectContaining({ sequence: 0, text: 'early\n' })],
      }),
    ]);

    const yielded = evaluateSimulationWorkerRequest({
      ...preflightRequest('serial-yielded'),
      kind: 'advance',
      document: serialDocument,
      state: resetElectronicsTimedState(),
      requestedHorizonMicroseconds: 10_000,
    });
    expect(yielded.ok).toBe(true);
    if (!yielded.ok || yielded.kind !== 'advance') return;
    expect(yielded.advance.executionStatus).toBe('yielded');
    expect(yielded.advance.serial[0]).toMatchObject({
      componentId: 'uno',
      begun: true,
      baudRate: 9600,
      tx: [expect.objectContaining({ sequence: 0, text: 'early\n' })],
    });
  });

  it('rejects invalid protocol, solver and non-integer horizons', () => {
    const wrongProtocol = evaluateSimulationWorkerRequest({
      ...preflightRequest(),
      protocolVersion: 999,
    } as unknown as SimulationPreflightRequest);
    const wrongSolver = evaluateSimulationWorkerRequest({
      ...preflightRequest(),
      engineRevision: 'missing-solver',
    } as unknown as SimulationPreflightRequest);
    const invalidHorizon = evaluateSimulationWorkerRequest({
      ...preflightRequest('invalid-horizon'),
      kind: 'advance',
      document: circuit,
      state: resetElectronicsTimedState(),
      requestedHorizonMicroseconds: 1.5,
    });

    expect(wrongProtocol).toMatchObject({ ok: false, code: 'protocol-mismatch' });
    expect(wrongSolver).toMatchObject({ ok: false, code: 'solver-mismatch' });
    expect(invalidHorizon).toMatchObject({ ok: false, code: 'invalid-request' });
  });

  it('sends canonical state and integer horizon through the client boundary', async () => {
    const worker = new FakeWorker();
    const client = new ElectronicsSimulationWorkerClient(() => worker);
    const generation = client.beginGeneration('project-session-a');
    const state = resetElectronicsTimedState();
    const pending = client.advance(generation, circuit, state, 25_000);
    const request = worker.messages[0];
    expect(request).toMatchObject({
      kind: 'advance',
      requestedHorizonMicroseconds: 25_000,
      state,
    });
    expect(request && 'simulationTimeMs' in request).toBe(false);
    expect(request && 'previousResult' in request).toBe(false);

    worker.respondTo(0);
    const advance = await pending;
    expect(advance).toMatchObject({
      executionStatus: 'ready',
      requestedHorizonMicroseconds: 25_000,
      committedHorizonMicroseconds: 25_000,
    });
    client.dispose();
  });

  it('terminates a superseded generation and rejects its pending request', async () => {
    const workers: FakeWorker[] = [];
    const client = new ElectronicsSimulationWorkerClient(() => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    });
    const firstGeneration = client.beginGeneration('project-session-a');
    const pending = client.preflight(firstGeneration, circuit);
    const secondGeneration = client.beginGeneration('project-session-b');

    await expect(pending).rejects.toThrow('superseded');
    expect(workers[0]?.terminated).toBe(true);
    expect(workers[0]?.messages.at(-1)).toMatchObject({
      kind: 'cancel-generation',
      generationId: firstGeneration,
    });
    expect(secondGeneration).toBeGreaterThan(firstGeneration);
    client.dispose();
  });

  it('rejects a response from the wrong project session', async () => {
    const worker = new FakeWorker();
    const client = new ElectronicsSimulationWorkerClient(() => worker);
    const generation = client.beginGeneration('project-session-a');
    const pending = client.preflight(generation, circuit);
    const request = worker.messages[0];
    if (!request || request.kind === 'cancel-generation') throw new Error('Missing request.');
    const response = evaluateSimulationWorkerRequest(request);

    worker.respond({ ...response, projectSessionId: 'foreign-session' });
    await expect(pending).rejects.toMatchObject({
      code: 'stale-response',
      message: 'Stale Electronics Worker response was discarded.',
    });
    client.dispose();
  });

  it('retains invalid-response codes for wrong Worker response kinds', async () => {
    const preflightWorker = new FakeWorker();
    const preflightClient = new ElectronicsSimulationWorkerClient(() => preflightWorker);
    const preflightGeneration = preflightClient.beginGeneration('project-session-a');
    const preflight = preflightClient.preflight(preflightGeneration, circuit);
    const preflightRequest = preflightWorker.messages[0];
    if (!preflightRequest || preflightRequest.kind === 'cancel-generation')
      throw new Error('Missing preflight request.');
    preflightWorker.respond({
      ...evaluateSimulationWorkerRequest(preflightRequest),
      kind: 'advance',
    } as ElectronicsSimulationWorkerResponse);
    await expect(preflight).rejects.toMatchObject({ code: 'invalid-response' });
    preflightClient.dispose();

    const advanceWorker = new FakeWorker();
    const advanceClient = new ElectronicsSimulationWorkerClient(() => advanceWorker);
    const advanceGeneration = advanceClient.beginGeneration('project-session-b');
    const advance = advanceClient.advance(
      advanceGeneration,
      circuit,
      resetElectronicsTimedState(),
      100_000,
    );
    const advanceRequest = advanceWorker.messages[0];
    if (!advanceRequest || advanceRequest.kind === 'cancel-generation')
      throw new Error('Missing advance request.');
    advanceWorker.respond({
      ...evaluateSimulationWorkerRequest(advanceRequest),
      kind: 'preflight',
    } as ElectronicsSimulationWorkerResponse);
    await expect(advance).rejects.toMatchObject({ code: 'invalid-response' });
    advanceClient.dispose();
  });

  it('bounds silent requests and terminates the failed Worker', async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker();
    const client = new ElectronicsSimulationWorkerClient(() => worker, 100);
    const generation = client.beginGeneration('project-session-a');
    const pending = expect(client.preflight(generation, circuit)).rejects.toMatchObject({
      code: 'worker-timeout',
      message: expect.stringContaining('timed out'),
    });

    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(worker.terminated).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    client.dispose();
  });

  it('classifies a crashed Worker and recovers on a new generation', async () => {
    const workers: FakeWorker[] = [];
    const client = new ElectronicsSimulationWorkerClient(() => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    });
    const failedGeneration = client.beginGeneration('project-session-a');
    const failed = client.preflight(failedGeneration, circuit);
    workers[0]?.fail('Worker runtime crashed');
    await expect(failed).rejects.toMatchObject({
      code: 'worker-runtime',
      message: 'Worker runtime crashed',
    });
    expect(workers[0]?.terminated).toBe(true);

    const recoveredGeneration = client.beginGeneration('project-session-b');
    const recovered = client.preflight(recoveredGeneration, circuit);
    workers[1]?.respondTo(0);
    await expect(recovered).resolves.toMatchObject({ status: 'solved' });
    workers[0]?.respondTo(0);
    expect(workers[1]?.terminated).toBe(false);
    client.dispose();
  });

  it('contains startup failure and recovers on a new generation', async () => {
    const worker = new FakeWorker();
    const factory = vi
      .fn<() => ElectronicsSimulationWorkerLike>()
      .mockImplementationOnce(() => {
        throw new Error('Worker startup blocked');
      })
      .mockReturnValue(worker);
    const client = new ElectronicsSimulationWorkerClient(factory);

    const failedGeneration = client.beginGeneration('project-session-a');
    await expect(client.preflight(failedGeneration, circuit)).rejects.toMatchObject({
      code: 'worker-start',
      message: 'Worker startup blocked',
    });
    const recoveredGeneration = client.beginGeneration('project-session-b');
    const recovered = client.preflight(recoveredGeneration, circuit);
    worker.respondTo(0);
    await expect(recovered).resolves.toMatchObject({ status: 'solved' });
    client.dispose();
  });

  it('returns stale generation errors as rejected promises', async () => {
    const client = new ElectronicsSimulationWorkerClient(() => new FakeWorker());
    const staleGeneration = client.beginGeneration('project-session-a');
    client.beginGeneration('project-session-b');

    const stale = client.preflight(staleGeneration, circuit);
    expect(stale).toBeInstanceOf(Promise);
    await expect(stale).rejects.toMatchObject({
      code: 'cancelled',
      message: 'Electronics simulation generation is no longer active.',
    });
    client.dispose();
  });
});

describe('ASA Electronics Worker module message loop', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('does not let a mismatched protocol poison the active generation', async () => {
    const posted: ElectronicsSimulationWorkerResponse[] = [];
    const scope = {
      onmessage: null as ((event: MessageEvent<ElectronicsSimulationWorkerRequest>) => void) | null,
      postMessage: (message: ElectronicsSimulationWorkerResponse) => posted.push(message),
    };
    vi.stubGlobal('self', scope);
    await import('../simulation.worker');

    const invalid = {
      ...preflightRequest('invalid-protocol', 99),
      protocolVersion: 999,
    } as unknown as ElectronicsSimulationWorkerRequest;
    scope.onmessage?.({ data: invalid } as MessageEvent<ElectronicsSimulationWorkerRequest>);
    expect(posted[0]).toMatchObject({ ok: false, code: 'protocol-mismatch' });

    scope.onmessage?.({ data: preflightRequest('still-current', 2) } as MessageEvent);
    expect(posted[1]).toMatchObject({
      ok: true,
      kind: 'preflight',
      requestId: 'still-current',
      generationId: 2,
    });
  });

  it('cancels an in-flight batched execution while its event loop yields', async () => {
    vi.useFakeTimers();
    let clock = 0;
    const timer = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 4));
    const posted: ElectronicsSimulationWorkerResponse[] = [];
    const scope = {
      onmessage: null as ((event: MessageEvent<ElectronicsSimulationWorkerRequest>) => void) | null,
      postMessage: (message: ElectronicsSimulationWorkerResponse) => posted.push(message),
    };
    vi.stubGlobal('self', scope);
    try {
      await import('../simulation.worker');
      scope.onmessage?.({
        data: {
          ...preflightRequest('pending', 3),
          kind: 'advance',
          document: {
            ...arduinoCircuit,
            components: arduinoCircuit.components.map((c) => ({
              ...c,
              stateProperties: { arduinoSource: 'void loop(){}' },
            })),
          },
          state: resetElectronicsTimedState(),
          requestedHorizonMicroseconds: 50000,
        },
      } as MessageEvent);
      expect(posted).toHaveLength(0);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      scope.onmessage?.({
        data: { ...preflightRequest('cancel', 3), kind: 'cancel-generation' },
      } as MessageEvent);
      await vi.runAllTimersAsync();
      expect(posted).toHaveLength(0);
      scope.onmessage?.({ data: preflightRequest('next', 4) } as MessageEvent);
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({ requestId: 'next', generationId: 4, ok: true });
    } finally {
      timer.mockRestore();
      vi.useRealTimers();
    }
  });

  it('drops a cancelled generation and accepts the next one', async () => {
    const posted: ElectronicsSimulationWorkerResponse[] = [];
    const scope: {
      onmessage: ((event: MessageEvent<ElectronicsSimulationWorkerRequest>) => void) | null;
      postMessage: (message: ElectronicsSimulationWorkerResponse) => void;
    } = {
      onmessage: null,
      postMessage: (message) => posted.push(message),
    };
    vi.stubGlobal('self', scope);
    await import('../simulation.worker');

    scope.onmessage?.({ data: preflightRequest('runtime-current', 2) } as MessageEvent);
    expect(posted).toHaveLength(1);

    scope.onmessage?.({
      data: {
        ...preflightRequest('cancel-2', 2),
        kind: 'cancel-generation',
      },
    } as unknown as MessageEvent<ElectronicsSimulationWorkerRequest>);
    scope.onmessage?.({ data: preflightRequest('runtime-stale', 2) } as MessageEvent);
    expect(posted).toHaveLength(1);

    scope.onmessage?.({ data: preflightRequest('runtime-next', 3) } as MessageEvent);
    expect(posted).toHaveLength(2);
    expect(posted[1]).toMatchObject({
      ok: true,
      kind: 'preflight',
      requestId: 'runtime-next',
      generationId: 3,
    });
  });

  it('isolates retained algebra by live generation and project and revokes it on a fault', async () => {
    const open = vi.spyOn(electronicsEngine, 'createElectronicsAdvanceSession');
    // Module resets isolate the Worker; its reimport must see the same real engine with this spy.
    vi.doMock('@asa-lab/electronics/engine', () => electronicsEngine);
    let receive: (response: ElectronicsSimulationWorkerResponse) => void;
    const scope = {
      onmessage: null as ((event: MessageEvent<ElectronicsSimulationWorkerRequest>) => void) | null,
      postMessage: (message: ElectronicsSimulationWorkerResponse) => receive(message),
    };
    vi.stubGlobal('self', scope);
    try {
      await import('../simulation.worker');
      const first = {
        ...preflightRequest('first', 3),
        kind: 'advance' as const,
        document: arduinoCircuit,
        state: resetElectronicsTimedState(),
        requestedHorizonMicroseconds: 500,
      };
      const send = (request: typeof first) =>
        new Promise<SimulationTimedAdvancePayload>((resolve, reject) => {
          receive = (message) => {
            if (message.ok && message.kind === 'advance') resolve(message.advance);
            else reject(new Error('Expected an advance response'));
          };
          scope.onmessage?.({ data: request } as MessageEvent<ElectronicsSimulationWorkerRequest>);
        });
      const lastOwner = () => open.mock.lastCall?.[2]?.electricalTemplateOwner;
      const cold = await send(first);
      expect(cold.executionStatus).toBe('ready');
      const originalOwner = lastOwner();
      expect(originalOwner).toBeDefined();
      const continued = { ...first, state: cold.state, requestedHorizonMicroseconds: 600 };
      await send(continued);
      expect(lastOwner()).toBe(originalOwner);

      const newProject = { ...continued, projectSessionId: 'different-project' };
      await send(newProject);
      const projectOwner = lastOwner();
      expect(projectOwner).not.toBe(originalOwner);
      const rejected = await send({ ...newProject, requestedHorizonMicroseconds: 400 });
      expect(rejected.executionStatus).toBe('fault');
      await send(newProject);
      const recoveredOwner = lastOwner();
      expect(recoveredOwner).not.toBe(projectOwner);

      scope.onmessage?.(
        new MessageEvent<ElectronicsSimulationWorkerRequest>('message', {
          data: { ...preflightRequest('cancel', 3), kind: 'cancel-generation' },
        }),
      );
      await send({ ...newProject, generationId: 4 });
      expect(lastOwner()).not.toBe(recoveredOwner);
    } finally {
      vi.doUnmock('@asa-lab/electronics/engine');
      open.mockRestore();
    }
  });
});

describe('bounded private Worker execution', () => {
  it('does not grant a native dedicated slice to an ordinary module session', () => {
    const request = { requestedHorizonMicroseconds: 100, state: resetElectronicsTimedState() };
    expect(openDedicatedElectronicsAdvanceSession(arduinoCircuit, request, {})).toBeNull();
    expect(createElectronicsAdvanceSession(arduinoCircuit, request)).not.toHaveProperty(
      'stepThroughOwnedPauses',
    );
  });

  const request = () => ({
    ...preflightRequest('batched'),
    kind: 'advance' as const,
    document: {
      ...arduinoCircuit,
      components: arduinoCircuit.components.map((c) => ({
        ...c,
        stateProperties: {
          arduinoSource: 'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);}',
        },
      })),
    },
    state: resetElectronicsTimedState(),
    requestedHorizonMicroseconds: 4000,
  });
  it('publishes only ready C=H after multiple canonical batches and accounts preparation CPU', async () => {
    const input = request();
    let clock = 0,
      yields = 0;
    const timer = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 4));
    try {
      const response = await evaluateSimulationWorkerRequestBatched(
        input,
        () => true,
        async () => {
          yields++;
        },
      );
      expect(yields).toBeGreaterThan(0);
      expect(response).toMatchObject({
        ok: true,
        kind: 'advance',
        advance: {
          executionStatus: 'ready',
          committedHorizonMicroseconds: 4000,
          requestedHorizonMicroseconds: 4000,
        },
      });
      if (!response?.ok || response.kind !== 'advance')
        throw new Error('Expected complete Worker frame');
      expect(response.advance.result?.quality?.passed).toBe(true);
      expect(response.metrics.computeMs).toBeGreaterThan(0);
      expect(
        JSON.parse(response.advance.state.continuation!.serializedState).boards[0].runtime
          .outputVoltages.d13,
      ).toBe(5);
    } finally {
      timer.mockRestore();
    }
  });
  it('discards all pending progress on cancellation at an actual CPU yield', async () => {
    let active = true,
      clock = 0,
      yields = 0;
    const timer = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 4));
    try {
      const response = await evaluateSimulationWorkerRequestBatched(
        request(),
        () => active,
        async () => {
          yields++;
          active = false;
        },
      );
      expect(yields).toBe(1);
      expect(response).toBeNull();
    } finally {
      timer.mockRestore();
    }
  });
  it('owns the projected document while its caller mutates a request during yield', async () => {
    const input = request();
    let clock = 0;
    const timer = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 4));
    try {
      const expected = analyseElectronicsSnapshot(input.document).topologySignature;
      const response = await evaluateSimulationWorkerRequestBatched(
        input,
        () => true,
        async () => {
          Object.assign(input.document, { components: [] });
          input.requestedHorizonMicroseconds = 0;
        },
      );
      expect(response).toMatchObject({
        ok: true,
        kind: 'advance',
        advance: { requestedHorizonMicroseconds: 4000, result: { topologySignature: expected } },
      });
    } finally {
      timer.mockRestore();
    }
  });
});

describe('Worker owned-session disposal', () => {
  it.each(['ready', 'cancel', 'yield-throw', 'current-throw'] as const)(
    'releases the session on %s without masking the original outcome',
    async (scenario) => {
      const request = {
        ...preflightRequest('dispose'),
        kind: 'advance' as const,
        document: {
          ...arduinoCircuit,
          components: arduinoCircuit.components.map((component) => ({
            ...component,
            stateProperties: {
              arduinoSource: 'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);}',
            },
          })),
        },
        state: resetElectronicsTimedState(),
        requestedHorizonMicroseconds: 4000,
      };
      const original = electronicsEngine.createElectronicsAdvanceSession;
      let disposed = 0,
        clock = 0,
        current = true,
        yields = 0;
      const timer = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 4));
      const create = vi
        .spyOn(electronicsEngine, 'createElectronicsAdvanceSession')
        .mockImplementation((...args) => {
          const session = original(...args);
          return {
            ...session,
            dispose() {
              disposed++;
              session.dispose();
            },
          };
        });
      try {
        const operation = evaluateSimulationWorkerRequestBatched(
          request,
          () => {
            if (scenario === 'current-throw') throw new Error('current failure');
            return current;
          },
          async () => {
            yields++;
            if (scenario === 'cancel') current = false;
            if (scenario === 'yield-throw') throw new Error('yield failure');
          },
        );
        if (scenario === 'current-throw')
          await expect(operation).rejects.toThrow('current failure');
        else {
          const result = await operation;
          if (scenario === 'cancel') expect(result).toBeNull();
          else if (scenario === 'yield-throw')
            expect(result).toMatchObject({ ok: false, code: 'internal', message: 'yield failure' });
          else
            expect(result).toMatchObject({
              ok: true,
              advance: { executionStatus: 'ready', committedHorizonMicroseconds: 4000 },
            });
          expect(yields).toBeGreaterThan(0);
        }
        expect(disposed).toBe(1);
        expect(request.state.continuation).toBeNull();
      } finally {
        timer.mockRestore();
        create.mockRestore();
      }
    },
  );
});

describe('actual LED optical observation through the production Worker evaluator', () => {
  it('ignores optional wake preparations outside a dedicated Worker and preserves canonical responses', async () => {
    type AdvanceReply = Extract<ElectronicsSimulationWorkerResponse, { ok: true; kind: 'advance' }>;
    const posted: ElectronicsSimulationWorkerResponse[] = [];
    const scope = {
      onmessage: null as ((event: MessageEvent<ElectronicsSimulationWorkerMessage>) => void) | null,
      postMessage: (reply: ElectronicsSimulationWorkerResponse) => posted.push(reply),
    };
    vi.stubGlobal('self', scope);
    const createOwner = vi.spyOn(
      electronicsEngine,
      'createElectronicsWorkerElectricalTemplateOwner',
    );
    const prepareWake = vi.spyOn(electronicsEngine, 'prepareDedicatedElectronicsSleepingWake');
    vi.doMock('@asa-lab/electronics/engine', () => electronicsEngine);
    try {
      await import('../simulation.worker');
      const send = (request: ElectronicsSimulationWorkerMessage) =>
        scope.onmessage!({
          data: structuredClone(request),
        } as MessageEvent<ElectronicsSimulationWorkerMessage>);
      const advance = async (request: SimulationAdvanceRequest): Promise<AdvanceReply> => {
        send(request);
        await vi.waitFor(() => expect(posted.at(-1)?.requestId).toBe(request.requestId));
        const reply = posted.pop()!;
        if (!reply.ok || reply.kind !== 'advance') throw Error('Expected a canonical advance');
        return reply;
      };
      const first = {
        ...ledRequest(
          'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);delay(30);digitalWrite(13,LOW);delay(30);}',
        ),
        requestedHorizonMicroseconds: 20_000,
      };
      const base = await advance(first);
      expect(base.advance.state.continuation?.clockProfileId).toBe('electrothermal-events-v2');
      const next = {
        ...first,
        state: base.advance.state,
        requestedHorizonMicroseconds: 30_005,
        requestId: 'canonical',
      };
      const direct = await advance(next);
      const prepare = () => send({ ...next, kind: 'prepare-advance', requestId: 'expected-wake' });
      const id = { preparedRequestId: 'expected-wake' };
      prepare();
      await Promise.resolve();
      expect(posted).toEqual([]);
      const owner = createOwner.mock.results.at(-1)?.value;
      expect(owner).toBeDefined();
      expect(prepareWake.mock.lastCall?.[2].electricalTemplateOwner).toBe(owner);
      const granted = await advance({ ...next, ...id });
      expect(granted.metrics.preparedComputeMs).toBeUndefined();
      expect(granted.advance).toEqual(direct.advance);
      for (const changed of [
        { requestedHorizonMicroseconds: 30_004 },
        { state: first.state },
        { document: { ...next.document, annotations: [] } },
        {
          inputEvents: [
            {
              atMicroseconds: 20_001,
              targetId: 'uno',
              operation: 'serialRx' as const,
              payload: 'A',
            },
          ],
        },
        { ...id, preparedRequestId: 'stale-grant' },
      ]) {
        prepare();
        const request = { ...next, ...id, ...changed };
        const fallback = await advance(request);
        expect(fallback.metrics.preparedComputeMs).toBeUndefined();
        const { preparedRequestId, ...ordinary } = request;
        expect(preparedRequestId).toBeTruthy();
        expect(fallback.advance).toEqual((await advance(ordinary)).advance);
      }
      prepare();
      send({ ...next, kind: 'discard-preparation', ...id });
      expect((await advance({ ...next, ...id })).metrics.preparedComputeMs).toBeUndefined();
      prepare();
      send({ ...next, kind: 'cancel-generation' });
      prepareWake.mockClear();
      prepare();
      expect(prepareWake).not.toHaveBeenCalled();
      expect(
        (await advance({ ...next, ...id, generationId: next.generationId + 1 })).metrics
          .preparedComputeMs,
      ).toBeUndefined();
      expect(posted).toEqual([]);
    } finally {
      vi.doUnmock('@asa-lab/electronics/engine');
      prepareWake.mockRestore();
      createOwner.mockRestore();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  function ledRequest(source: string) {
    const document: SchematicDocument = {
      ...arduinoCircuit,
      components: [
        { ...arduinoCircuit.components[0]!, stateProperties: { arduinoSource: source } },
        {
          id: 'r',
          kind: 'resistor',
          componentTypeId: 'resistor-axial',
          pinIds: ['lead-1', 'lead-2'],
          value: 330,
          position: { x: 50, y: 0 },
        },
        {
          id: 'led',
          kind: 'led',
          componentTypeId: 'led-5mm',
          pinIds: ['anode', 'cathode'],
          value: 2,
          position: { x: 100, y: 0 },
        },
      ],
      connections: [
        {
          id: 'drive',
          from: { componentId: 'uno', terminal: 'd13' },
          to: { componentId: 'r', terminal: 'lead-1' },
        },
        {
          id: 'series',
          from: { componentId: 'r', terminal: 'lead-2' },
          to: { componentId: 'led', terminal: 'anode' },
        },
        {
          id: 'ground',
          from: { componentId: 'led', terminal: 'cathode' },
          to: { componentId: 'uno', terminal: 'power-gnd-1' },
        },
      ],
    };
    return {
      ...preflightRequest('led-temporal'),
      kind: 'advance' as const,
      document,
      state: resetElectronicsTimedState(),
      requestedHorizonMicroseconds: 100_123,
    };
  }

  it('publishes complete optical history beside the unchanged actual electrical result', async () => {
    const request = ledRequest(
      'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);delay(1);digitalWrite(13,LOW);delay(1);}',
    );
    const response = await evaluateSimulationWorkerRequestBatched(request, () => true);
    expect(response).toMatchObject({
      ok: true,
      kind: 'advance',
      advance: {
        executionStatus: 'ready',
        committedHorizonMicroseconds: 100_123,
        ledTemporal: {
          fromMicroseconds: 0,
          toMicroseconds: 100_123,
          profile: 'ordinary-led-held-v1',
        },
      },
    });
    if (!response?.ok || response.kind !== 'advance')
      throw new Error('missing ready optical frame');
    const session = createElectronicsAdvanceSession(request.document, {
      requestedHorizonMicroseconds: request.requestedHorizonMicroseconds,
      state: request.state,
    });
    let direct;
    do {
      direct = session.step();
    } while (!direct);
    expect(response.advance.state).toStrictEqual(direct.state);
    expect(response.advance.result!.components).toStrictEqual(direct.observation!.components);
    const led = response.advance.ledTemporal!.components[0]!;
    expect(led.componentId).toBe('led');
    expect(led.transitionCount).toBeGreaterThan(90);
    expect(led.samples.some((sample) => sample.brightness > 0 && sample.current > 0)).toBe(true);
    expect(led.samples.some((sample) => sample.brightness === 0)).toBe(true);
    expect(led.litDurationMicroseconds / 100_123).toBeCloseTo(0.5, 2);
    expect(request.state.continuation).toBeNull();
  });

  it('discards observed light if the current generation is cancelled during a private CPU yield', async () => {
    const request = ledRequest(
      'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);}',
    );
    let clock = 0;
    let current = true;
    const timer = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 4));
    try {
      const response = await evaluateSimulationWorkerRequestBatched(
        request,
        () => current,
        async () => {
          current = false;
        },
      );
      expect(response).toBeNull();
      expect(request.state.continuation).toBeNull();
    } finally {
      timer.mockRestore();
    }
  });

  it('matches an isolated run after a circuit keeps its IDs and changes the resistance', async () => {
    const request = {
      ...ledRequest(
        'void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);}void loop(){delay(1);}',
      ),
      requestedHorizonMicroseconds: 20_000,
    };
    const owner = createElectronicsWorkerElectricalTemplateOwner();
    const electrical = async (input: typeof request, reusableOwner?: typeof owner) => {
      const response = await evaluateSimulationWorkerRequestBatched(
        input,
        () => true,
        undefined,
        reusableOwner,
      );
      if (!response?.ok || response.kind !== 'advance') throw new Error('Missing advance response');
      expect(response.advance.executionStatus).toBe('ready');
      return response.advance;
    };
    const original = await electrical(request, owner);
    const continued = { ...request, state: original.state, requestedHorizonMicroseconds: 40_000 };
    expect(await electrical(continued, owner)).toStrictEqual(await electrical(continued));
    const openRequest = vi.fn(() => {
      throw new Error('Untrusted slot provider');
    });
    const forgedOwner = { ...owner, openRequest };
    expect(await electrical(continued, forgedOwner)).toStrictEqual(await electrical(continued));
    expect(openRequest).not.toHaveBeenCalled();

    const changed = {
      ...request,
      document: {
        ...request.document,
        components: request.document.components.map((component) =>
          component.id === 'r' ? { ...component, value: 680 } : component,
        ),
      },
    };
    const updated = await electrical(changed, owner);
    expect(updated).toStrictEqual(await electrical(changed));
    expect(
      updated.result?.components.find((component) => component.componentId === 'led')?.current,
    ).toBeLessThan(
      original.result!.components.find((component) => component.componentId === 'led')!.current,
    );
  });
});

describe('increment expressions through the production Worker evaluator', () => {
  const source = `int checks=0;int total=0;int pin=12;
    void setup(){pinMode(12,OUTPUT);pinMode(13,OUTPUT);Serial.begin(9600);
      while(++checks<3 && total<3){Serial.println(total++);digitalWrite(pin++,HIGH);delayMicroseconds(3);}
      Serial.println(checks);Serial.println(pin);int skipped=false && ++pin;
      Serial.println(pin--);Serial.println(++pin);delay(1);}
    void loop(){delay(100);}`;
  function request(code = source) {
    return {
      ...preflightRequest('increment-expression'),
      kind: 'advance' as const,
      document: {
        ...arduinoCircuit,
        components: [
          { ...arduinoCircuit.components[0]!, stateProperties: { arduinoSource: code } },
        ],
      },
      state: resetElectronicsTimedState(),
      requestedHorizonMicroseconds: 2000,
    };
  }
  it('matches full direct JSON budget-one continuation, Serial values and GPIO for executable source', async () => {
    const input = request();
    const response = await evaluateSimulationWorkerRequestBatched(input, () => true);
    if (!response?.ok || response.kind !== 'advance') throw new Error('Missing increment advance');
    expect(response.advance.executionStatus).toBe('ready');
    expect(response.advance.serial[0]?.tx.map((entry) => entry.text)).toEqual([
      '0\n',
      '1\n',
      '3\n',
      '14\n',
      '14\n',
      '14\n',
    ]);
    let state = input.state;
    let direct;
    for (let slice = 0; slice < 10000; slice++) {
      direct = advanceElectronicsToHorizon(input.document, {
        state,
        requestedHorizonMicroseconds: 2000,
        maxEvents: 1,
      });
      if (direct.executionStatus !== 'yielded') break;
      state = JSON.parse(JSON.stringify(direct.state));
    }
    expect(direct?.executionStatus).toBe('ready');
    expect(response.advance.state).toStrictEqual(direct?.state);
    expect(response.advance.result?.components).toStrictEqual(direct?.observation?.components);
    const clock = JSON.parse(response.advance.state.continuation!.serializedState);
    expect(clock.boards[0].runtime.variables).toMatchObject({ checks: 3, total: 2, pin: 14 });
    expect(clock.boards[0].runtime.outputVoltages).toMatchObject({ d12: 5, d13: 5 });
    const paused = pauseElectronicsTimedState(response.advance.state);
    const stopped = evaluateSimulationWorkerRequest({
      ...input,
      state: paused,
      requestedHorizonMicroseconds: 3000,
    });
    expect(stopped).toMatchObject({ ok: true, advance: { state: paused } });
    const resumed = await evaluateSimulationWorkerRequestBatched(
      { ...input, state: resumeElectronicsTimedState(paused), requestedHorizonMicroseconds: 3000 },
      () => true,
    );
    expect(resumed).toMatchObject({ ok: true, advance: { executionStatus: 'ready' } });
    const reset = await evaluateSimulationWorkerRequestBatched(
      { ...input, state: resetElectronicsTimedState() },
      () => true,
    );
    if (!reset?.ok || reset.kind !== 'advance') throw new Error('Missing reset advance');
    expect(reset.advance).toStrictEqual(response.advance);
    const edited = request(source.replace('checks<3', 'checks<2'));
    const changed = await evaluateSimulationWorkerRequestBatched(
      { ...edited, generationId: 2, state: resetElectronicsTimedState() },
      () => true,
    );
    if (!changed?.ok || changed.kind !== 'advance') throw new Error('Missing edited advance');
    expect(changed.advance.serial[0]?.tx.map((entry) => entry.text)).toEqual([
      '0\n',
      '2\n',
      '13\n',
      '13\n',
      '13\n',
    ]);
  });
  it('discards increment work when a Stop or source edit supersedes a private batch', async () => {
    const input = request(
      'int n=0;void setup(){Serial.begin(9600);}void loop(){Serial.println(n++);digitalWrite(13,++n%2);}',
    );
    let current = true,
      clock = 0;
    const timer = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 4));
    try {
      const result = await evaluateSimulationWorkerRequestBatched(
        input,
        () => current,
        async () => {
          current = false;
        },
      );
      expect(result).toBeNull();
      expect(input.state).toEqual(resetElectronicsTimedState());
    } finally {
      timer.mockRestore();
    }
  });
});

it.each([
  ['value=pulseIn(n++,HIGH,5);', 3, 0, 2000],
  ['value=n++ +pulseIn(4,HIGH,5);', 3, 2, 2000],
  ['digitalWrite(n++,pulseIn(4,HIGH,5));', 3, -1, 2000],
  ['value=pulseIn(n++,HIGH,5)+pulseIn(n++,HIGH,7);', 4, 0, 2000],
  ['value=readUltrasonicCm(n++,4);', 3, 0, 1100000],
])(
  'resumes increment-containing blocking calls through production Worker: %s',
  async (body, n, value, horizon) => {
    const source = `int n=2;long value=-1;void setup(){pinMode(2,OUTPUT);Serial.begin(9600);${body}Serial.println(n);Serial.println(value);}void loop(){delay(100);}`;
    const document = {
      ...arduinoCircuit,
      components: [
        { ...arduinoCircuit.components[0]!, stateProperties: { arduinoSource: source } },
      ],
    };
    const request = {
      ...preflightRequest('waiting-increment'),
      kind: 'advance' as const,
      document,
      state: resetElectronicsTimedState(),
      requestedHorizonMicroseconds: horizon,
    };
    const response = await evaluateSimulationWorkerRequestBatched(request, () => true);
    if (!response?.ok || response.kind !== 'advance') throw new Error('No waiting response');
    expect(response.advance.executionStatus).toBe('ready');
    expect(response.advance.diagnostics).toEqual([]);
    expect(response.advance.serial[0]?.tx.map((entry) => entry.text)).toEqual([
      `${n}\n`,
      `${value}\n`,
    ]);
    let state = request.state;
    let direct;
    for (let slice = 0; slice < 10000; slice++) {
      direct = advanceElectronicsToHorizon(document, {
        state,
        requestedHorizonMicroseconds: horizon,
        maxEvents: 1,
      });
      if (direct.executionStatus !== 'yielded') break;
      state = JSON.parse(JSON.stringify(direct.state));
    }
    expect(direct?.executionStatus).toBe('ready');
    expect(response.advance.state).toStrictEqual(direct?.state);
    const runtime = JSON.parse(response.advance.state.continuation!.serializedState).boards[0]
      .runtime;
    expect(runtime.variables).toMatchObject({ n, value });
    expect(runtime.pendingEvaluation).toBeUndefined();
  },
);
