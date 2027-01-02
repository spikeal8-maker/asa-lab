import { afterEach, expect, it, vi } from 'vitest';
import type { SimulationKernel } from '../simulation-worker-kernel';
import {
  ELECTRONICS_SIMULATION_ENGINE_REVISION as engineRevision,
  ELECTRONICS_SIMULATION_WORKER_PROTOCOL as protocolVersion,
  liveDocumentSender,
  type ElectronicsSimulationWorkerResponse,
  type SimulationAdvanceRequest,
} from '../simulation-worker-protocol';
import {
  installSimulationWorker,
  type ElectronicsSimulationWorkerScope,
} from '../simulation-worker-runtime';

const base = { engineRevision, protocolVersion, projectSessionId: 'drive', generationId: 1 };

function state(at: number, serializedState = String(at)): SimulationAdvanceRequest['state'] {
  return {
    version: 1,
    lifecycle: 'running',
    continuation: {
      version: 1,
      clockContractVersion: 1,
      engineContractVersion: 1,
      clockProfileId: 'electrothermal-v1',
      documentDigest: 'drive',
      modelSetDigest: 'test',
      committedHorizonMicroseconds: at,
      serializedState,
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

async function start() {
  vi.useFakeTimers();
  const calls: SimulationAdvanceRequest[] = [];
  const replies: ElectronicsSimulationWorkerResponse[] = [];
  const scope: ElectronicsSimulationWorkerScope = {
    onmessage: null,
    postMessage: (reply) => replies.push(structuredClone(reply)),
  };
  // No DOM, solver or application clock. The replacement advances only on a worker call.
  const kernel: SimulationKernel<object> = {
    open: () => ({}),
    close: vi.fn(),
    inspect: () => {
      throw Error('Unexpected preflight');
    },
    sameState: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    async advance(request) {
      calls.push(request);
      const at = request.requestedHorizonMicroseconds;
      return {
        ...base,
        generationId: request.generationId,
        requestId: request.requestId,
        kind: 'advance',
        ok: true,
        metrics: { computeMs: 1, executionStatus: 'ready', solverRevision: engineRevision },
        advance: {
          executionStatus: 'ready',
          requestedHorizonMicroseconds: at,
          committedHorizonMicroseconds: at,
          state: state(at),
          serial: [],
          diagnostics: [],
          result: {
            solved: true,
            status: 'solved',
            current: 0,
            components: [],
            nodes: [],
            iterations: 1,
            diagnostics: [],
            numericalResidual: 0,
            numericalTolerance: 1e-9,
            quality: {
              finite: true,
              passed: true,
              maxKclResidualAmp: 0,
              maxSourceVoltageResidualVolt: 0,
              powerBalanceResidualWatt: 0,
              powerBalanceToleranceWatt: 1e-9,
              kclToleranceAmp: 1e-9,
              sourceVoltageToleranceVolt: 1e-9,
            },
          },
        },
      };
    },
  };
  installSimulationWorker(scope, kernel, {
    now: () => performance.now(),
    schedule(run, delay) {
      const id = setTimeout(run, delay);
      return () => clearTimeout(id);
    },
  });
  const send = liveDocumentSender((data) =>
    scope.onmessage!(new MessageEvent('message', { data: structuredClone(data) })),
  );
  const first: SimulationAdvanceRequest = {
    ...base,
    kind: 'advance',
    requestId: 'start',
    liveClock: true,
    document: {
      schemaVersion: 4,
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: true, maxIterations: 24 },
      connections: [],
      components: [
        { id: 'knob', kind: 'potentiometer', value: 10000, position: { x: 20, y: 0 } },
        {
          id: 'bridge',
          kind: 'visual',
          componentTypeId: 'l298n-motor-driver',
          value: 0,
          position: { x: 0, y: 0 },
        },
      ],
    },
    requestedHorizonMicroseconds: 25_000,
    state: state(0),
  };
  send(first);
  await vi.advanceTimersByTimeAsync(0);
  const next = {
    ...first,
    requestId: 'next',
    requestedHorizonMicroseconds: 50_000,
    state: state(25_000),
  };
  return { calls, replies, send, next, scope, close: kernel.close };
}

it('advances privately while the host stalls and hands over only explicitly requested intervals', async () => {
  const { calls, replies, send, next, close } = await start();
  await vi.advanceTimersByTimeAsync(349);
  expect(calls.at(-1)?.requestedHorizonMicroseconds).toBe(350_000);
  await vi.advanceTimersByTimeAsync(1);
  expect(calls.at(-1)?.requestedHorizonMicroseconds).toBe(375_000);
  await vi.advanceTimersByTimeAsync(100);
  expect(calls.map((c) => c.state.continuation?.committedHorizonMicroseconds)).toEqual(
    Array.from({ length: 17 }, (_, i) => i * 25_000),
  );
  expect(vi.getTimerCount()).toBe(0);
  expect(close).toHaveBeenCalledTimes(1);
  expect(replies).toHaveLength(1);
  send({ ...next, clockThroughMicroseconds: 75_000 });
  await vi.advanceTimersByTimeAsync(0);
  expect(replies[1]).toMatchObject({
    requestId: 'next',
    metrics: { pipelineHit: true, preparedComputeMs: 2 },
    advance: { state: state(50_000), following: { state: state(75_000) } },
  });
  send({ ...next, requestId: 'one', state: state(75_000), requestedHorizonMicroseconds: 100_000 });
  await vi.advanceTimersByTimeAsync(0);
  expect(replies[2]).toMatchObject({ requestId: 'one', advance: { state: state(100_000) } });
  expect(replies[2]).not.toHaveProperty('advance.following');
  expect(calls).toHaveLength(17);
});

it.each(['pause', 'cancel', 'input', 'document', 'state', 'horizon', 'partial pair'])(
  'discards unclaimed work on %s',
  async (action) => {
    const { calls, replies, send, scope, next } = await start();
    await vi.advanceTimersByTimeAsync(75);
    const count = calls.length;
    expect(count).toBeGreaterThan(1);
    if (action === 'pause' || action === 'cancel') {
      const stop = { ...base, requestId: 'stop' };
      if (action === 'pause')
        scope.onmessage!(
          new MessageEvent('message', { data: { ...stop, kind: 'suspend-clock' as const } }),
        );
      else send({ ...stop, kind: 'cancel-generation' });
      await vi.advanceTimersByTimeAsync(450);
      expect(calls).toHaveLength(count);
      expect(replies).toHaveLength(1);
    }
    send({
      ...next,
      ...(action === 'cancel' && { generationId: 2 }),
      ...(action === 'document' && { document: structuredClone(next.document) }),
      ...(action === 'input' && {
        inputEvents: [
          { atMicroseconds: 30_000, operation: 'wiperPosition', targetId: 'knob', payload: 0.5 },
        ],
      }),
      ...(action === 'state' && { state: state(25_000, 'changed') }),
      ...(action === 'horizon' && { requestedHorizonMicroseconds: 49_999 }),
      ...(action === 'partial pair' && { clockThroughMicroseconds: 74_999 }),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(count + 1);
    expect(calls.at(-1)?.requestId).toBe('next');
    expect(replies[1]).toMatchObject({ ok: true, requestId: 'next' });
    expect(replies[1]).not.toHaveProperty('metrics.pipelineHit');
  },
);
