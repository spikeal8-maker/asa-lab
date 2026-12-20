// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createElement, useLayoutEffect, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ClassroomElectronicsSimulation,
  ClassroomFreeElectronicsSimulation,
  ElectronicsSimulationArtifact,
  ElectronicsSimulationPayload,
} from '@asa-lab/contracts';
import {
  ElectronicsLiveSimulationWorkerController,
  type LiveSimulationWorkerCallbacks,
} from '../electronics/live-simulation-worker-controller';
import {
  ElectronicsSimulationWorkerClient,
  type ElectronicsSimulationWorkerLike,
} from '../electronics/simulation-worker-client';
import { configureProductionLibrary } from '../electronics/production-manifest-adapter';
import {
  evaluateSimulationWorkerRequest,
  evaluateDedicatedSimulationWorkerRequest,
} from '../electronics/simulation-worker-evaluator';
import type {
  ElectronicsSimulationWorkerResponse,
  ElectronicsSimulationWorkerMessage,
} from '../electronics/simulation-worker-protocol';
import {
  PUBLIC_SIMULATION_BUDGET,
  PublicElectronicsRuntime,
  publicSimulationDocument,
} from './electronics-public-runtime';

const simulation = (): ElectronicsSimulationPayload => ({
  schemaVersion: 3,
  status: 'simulation',
  viewerFamily: 'electronics',
  solverIterations: 24,
  capabilities: { readOnly: true, interactive: true, download: false },
  components: [
    { id: 'button', kind: 'button', position: { x: 0, y: 0 }, value: 0, state: false },
    {
      id: 'uno',
      kind: 'visual',
      componentTypeId: 'arduino-uno',
      position: { x: 50, y: 50 },
      value: 5,
      stateProperties: {
        arduinoSource:
          'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,LOW);delay(10);}',
      },
    },
  ],
  connections: [],
});
const artifact = (): ElectronicsSimulationArtifact => ({
  ...simulation(),
  provenance: { publicationId: '123e4567-e89b-42d3-a456-426614174001', revisionNumber: 1 },
});
function opening(submission?: ClassroomElectronicsSimulation | ClassroomFreeElectronicsSimulation) {
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  let callbacks!: LiveSimulationWorkerCallbacks;
  const controller = {
    start: vi.fn((_id, _doc, value) => {
      callbacks = value;
    }),
    update: vi.fn(),
    dispose: vi.fn(),
  };
  const stop = vi.fn();
  const source = artifact();
  const host = new PublicElectronicsRuntime(
    submission ?? source,
    stop,
    controller as unknown as ElectronicsLiveSimulationWorkerController,
  );
  const ready = vi.fn();
  host.start(ready);
  return { host, source, stop, controller, callbacks, ready };
}
function setup(submission?: ClassroomElectronicsSimulation | ClassroomFreeElectronicsSimulation) {
  const session = opening(submission);
  session.callbacks.onInitialReady!(0);
  return session;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe('bounded classroom electronics host', () => {
  const submission = (): ClassroomElectronicsSimulation => ({
    submissionId: '123e4567-e89b-42d3-a456-426614174002',
    projectVersionId: '123e4567-e89b-42d3-a456-426614174003',
    simulation: simulation(),
  });

  it('starts from the saved work under a version-specific namespace and disposes on close', () => {
    const exact = submission();
    const { host, controller, callbacks } = setup(exact);
    const frozen = JSON.stringify(exact);
    expect(controller.start).toHaveBeenCalledWith(
      'classroom-submission:' + exact.submissionId + ':' + exact.projectVersionId,
      expect.objectContaining({
        components: expect.arrayContaining([
          expect.objectContaining({
            stateProperties: expect.objectContaining({
              arduinoSource: exact.simulation.components[1]?.stateProperties?.arduinoSource,
            }),
          }),
        ]),
      }),
      expect.anything(),
    );
    host.input('button', { state: true });
    host.dispose();
    expect(JSON.stringify(exact)).toBe(frozen);
    expect(controller.dispose).toHaveBeenCalled();
    expect(callbacks.readHostHorizonMicroseconds?.()).toBeNull();
    expect(host.input('button', { state: false })).toBeNull();
  });

  it('starts each free project revision in its own private namespace', () => {
    const free = {
      projectId: '123e4567-e89b-42d3-a456-426614174004',
      revision: 7,
      simulation: simulation(),
    };
    const serialized = JSON.stringify(free);
    const { host, controller } = setup(free);
    expect(controller.start).toHaveBeenCalledExactlyOnceWith(
      'classroom-project:' + free.projectId + ':7',
      expect.anything(),
      expect.anything(),
    );
    host.input('button', { state: true });
    host.stop();
    expect(JSON.stringify(free)).toBe(serialized);
    expect(controller.dispose).toHaveBeenCalledTimes(1);
    const reopened = setup({ ...free, revision: 8 });
    expect(reopened.controller.start).toHaveBeenCalledWith(
      'classroom-project:' + free.projectId + ':8',
      expect.anything(),
      expect.anything(),
    );
    reopened.host.dispose();
  });
  function installLocalWorker(observe: (request: ElectronicsSimulationWorkerMessage) => void) {
    class LocalWorker {
      onmessage: ElectronicsSimulationWorkerLike['onmessage'] = null;
      postMessage(request: ElectronicsSimulationWorkerMessage) {
        observe(request);
        if (request.kind !== 'advance' && request.kind !== 'preflight') return;
        void evaluateDedicatedSimulationWorkerRequest(request, () => true).then((response) => {
          if (response) this.onmessage?.(new MessageEvent('message', { data: response }));
        });
      }
      terminate() {}
    }
    vi.stubGlobal('Worker', LocalWorker);
  }
  it.each(['classroom', 'publication'])(
    'starts the %s LED sketch without sending an unacknowledged preparation to the Worker',
    async (view) => {
      vi.spyOn(performance, 'now').mockReturnValue(0);
      vi.stubGlobal(
        'requestAnimationFrame',
        vi.fn(() => 1),
      );
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      const messages: string[] = [];
      installLocalWorker((request) => messages.push(request.kind));
      const source = artifact();
      const blink: ElectronicsSimulationPayload = {
        ...simulation(),
        components: [
          {
            ...source.components[1]!,
            pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
            stateProperties: {
              arduinoSource:
                'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);delay(60);digitalWrite(13,LOW);delay(60);}',
            },
          },
          {
            id: 'r',
            kind: 'resistor',
            value: 330,
            position: { x: 250, y: 50 },
            componentTypeId: 'resistor-axial',
            pinIds: ['lead-1', 'lead-2'],
          },
          {
            id: 'led',
            kind: 'led',
            value: 2,
            position: { x: 380, y: 50 },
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
      const stop = vi.fn(),
        ready = vi.fn();
      const host = new PublicElectronicsRuntime(
        view === 'classroom' ? { ...submission(), simulation: blink } : { ...source, ...blink },
        stop,
      );
      try {
        host.start(ready);
        await vi.waitFor(() =>
          expect(ready.mock.calls.length + stop.mock.calls.length).toBeGreaterThan(0),
        );
        expect(stop).not.toHaveBeenCalled();
        expect(ready).toHaveBeenCalledOnce();
        expect(messages).toEqual(['preflight', 'advance']);
      } finally {
        host.dispose();
      }
    },
  );
  it.each(['classroom', 'publication'])(
    'preserves both edges of an immediate %s tap for the sketch',
    async (view) => {
      let now = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => now);
      const raf = vi.fn<(callback: FrameRequestCallback) => number>().mockReturnValue(1);
      vi.stubGlobal('requestAnimationFrame', raf);
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      const times: number[] = [];
      installLocalWorker((request) => {
        if (request.kind === 'advance')
          for (const e of request.inputEvents ?? [])
            if (e.targetId === 'button') times.push(e.atMicroseconds);
      });
      const ready = vi.fn(),
        stop = vi.fn();
      const source = artifact();
      const components = source.components.map((c) =>
        c.id === 'uno' ? { ...c, pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'] } : c,
      );
      const host = new PublicElectronicsRuntime(
        view === 'classroom'
          ? { ...submission(), simulation: { ...simulation(), components } }
          : { ...source, components },
        stop,
      );
      try {
        host.start(ready);
        await vi.waitFor(() =>
          expect(ready.mock.calls.length + stop.mock.calls.length).toBeGreaterThan(0),
        );
        expect(stop).not.toHaveBeenCalled();
        expect(ready).toHaveBeenCalledOnce();
        expect(host.input('button', { state: true })).not.toBeNull();
        expect(host.input('button', { state: false })).not.toBeNull();
        for (let i = 0; i < 6 && times.length < 2; i++) {
          now += 25;
          raf.mock.calls.at(-1)![0](now);
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        expect(stop).not.toHaveBeenCalled();
        expect(times).toHaveLength(2);
        expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(30_000);
      } finally {
        host.dispose();
      }
    },
  );

  it('keeps a passive no-source circuit open after the Worker supplies a ready frame', async () => {
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 1),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const responses: ElectronicsSimulationWorkerResponse[] = [];
    const worker: ElectronicsSimulationWorkerLike = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage: (request) => {
        if (request.kind === 'cancel-generation') return;
        const response = evaluateSimulationWorkerRequest(request);
        responses.push(response);
        worker.onmessage?.(new MessageEvent('message', { data: response }));
      },
      terminate: vi.fn(),
    };
    const exact = submission();
    const passive: ClassroomElectronicsSimulation = {
      ...exact,
      simulation: {
        ...exact.simulation,
        components: [{ id: 'load', kind: 'resistor', position: { x: 0, y: 0 }, value: 1_000 }],
      },
    };
    const stop = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(
      new ElectronicsSimulationWorkerClient(() => worker, PUBLIC_SIMULATION_BUDGET.requestMs),
    );
    const host = new PublicElectronicsRuntime(passive, stop, controller);
    host.start();
    try {
      await vi.waitFor(() => {
        expect(responses).toContainEqual(
          expect.objectContaining({
            kind: 'advance',
            advance: expect.objectContaining({
              executionStatus: 'ready',
              result: expect.objectContaining({
                status: 'invalid',
                diagnostics: expect.arrayContaining([
                  expect.objectContaining({ code: 'no_source' }),
                ]),
              }),
            }),
          }),
        );
      });
      expect(stop).not.toHaveBeenCalled();
      expect(worker.terminate).not.toHaveBeenCalled();
    } finally {
      host.dispose();
    }
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('presents a resident LED in one RAF but waits for a new native image and joint layout', () => {
    configureProductionLibrary(
      JSON.parse(
        readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
      ),
    );
    const exact = submission();
    const { host, callbacks } = setup({
      ...exact,
      simulation: {
        ...exact.simulation,
        components: [
          {
            id: 'led',
            kind: 'led',
            componentTypeId: 'led-5mm',
            position: { x: 0, y: 0 },
            value: 2,
          },
        ],
      },
    });
    const tick = () => vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](performance.now());
    const sample = (brightness: number) =>
      callbacks.onResult({
        solved: true,
        status: 'solved',
        current: 0,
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
        components: [
          {
            componentId: 'led',
            brightness,
            current: 0,
            voltageDrop: 0,
            lit: brightness > 0,
            terminalVoltages: {},
          },
        ],
      });
    const element = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    const root = createRoot(document.createElement('div'));
    let resident = true;
    let mounted = true;
    let issueLease: () => void = () => {
      throw Error('Expected native preparation');
    };
    const { port } = host;
    function Lamp() {
      const snapshot = useSyncExternalStore(port.subscribe, port.getSnapshot);
      const { preparation } = snapshot;
      useLayoutEffect(() => {
        if (!preparation) return;
        const asset = preparation.assets.get('led')!;
        issueLease = () =>
          host.assetReadiness({
            token: preparation.token,
            asset,
            componentId: 'led',
            href: asset,
            element,
            bindingRevision: 1,
            status: 'ready',
            isCurrent: () => true,
            isActive: () => true,
          });
        if (resident) issueLease();
      }, [preparation]);
      useLayoutEffect(() => {
        const clear = mounted ? port.rendered('led', snapshot) : undefined;
        port.afterLayout(snapshot);
        return clear;
      }, [snapshot]);
      return null;
    }
    try {
      flushSync(() => root.render(createElement(Lamp)));
      sample(0);
      tick();
      const first = port.getCommittedSnapshot();
      expect(first?.ledAssets.size).toBe(1);
      expect(first?.frame.brightness.get('led')).toBe(0);
      const stale = issueLease;
      resident = false;
      sample(70);
      tick();
      stale();
      tick();
      expect(port.getSnapshot().observation).toBe(first);
      issueLease();
      expect(port.getCommittedSnapshot()).toBe(first);
      mounted = false;
      tick();
      const proposed = port.getSnapshot();
      expect(proposed.observation?.frame.brightness.get('led')).toBe(70);
      expect(proposed.committed).toBe(first);
      const clear = port.rendered('led', proposed);
      port.afterLayout(proposed);
      clear();
      expect(port.getCommittedSnapshot()).toBe(proposed.observation);
    } finally {
      root.unmount();
      host.dispose();
    }
  });

  it('exposes controls only after the current worker becomes ready', () => {
    const { host, ready, callbacks } = opening();
    expect(ready).not.toHaveBeenCalled();
    expect(host.input('button', { state: true })).toBeNull();
    callbacks.onInitialReady!(0);
    expect(ready).toHaveBeenCalledTimes(1);
    host.dispose();
    callbacks.onInitialReady!(1);
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it('discards an unsupported public result and never commits a partial frame', () => {
    const { host, stop, callbacks } = setup();
    callbacks.onResult({
      solved: false,
      status: 'unsupported',
      current: 0,
      components: [],
      nodes: [],
      diagnostics: [],
      iterations: 0,
      numericalResidual: 0,
      numericalTolerance: 0,
    });
    expect(stop).toHaveBeenCalledWith('Эту схему не удалось смоделировать.', true);
    expect(host.port.getSnapshot().committed).toBeNull();
    expect(host.input('button', { state: true })).toBeNull();
  });

  it.each(['unsupported', 'nonconvergent'] as const)(
    'stops simulations with status %s and requests the saved fallback',
    (status) => {
      const { host, controller, callbacks, stop } = setup(submission());
      callbacks.onResult({
        solved: false,
        status,
        current: 0,
        components: [],
        nodes: [],
        diagnostics: [],
        iterations: 0,
        numericalResidual: 0,
        numericalTolerance: 0,
      });
      expect(controller.dispose).toHaveBeenCalled();
      expect(stop).toHaveBeenCalledWith('Эту схему не удалось смоделировать.', true);
      expect(host.port.getSnapshot().committed).toBeNull();
      expect(host.input('button', { state: true })).toBeNull();
    },
  );
});

describe('bounded public electronics host', () => {
  it('terminates an unresponsive Worker at the public request deadline', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 1),
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const worker: ElectronicsSimulationWorkerLike = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    const stop = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(
      new ElectronicsSimulationWorkerClient(() => worker, PUBLIC_SIMULATION_BUDGET.requestMs),
    );
    const host = new PublicElectronicsRuntime(artifact(), stop, controller);
    host.start();
    await vi.advanceTimersByTimeAsync(PUBLIC_SIMULATION_BUDGET.requestMs + 1);
    expect(worker.terminate).toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(host.port.getSnapshot().committed).toBeNull();
    host.dispose();
  });
  it('bounds the entire session independently of successful request completions', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const { host, controller, stop } = setup();
    now.mockReturnValue(PUBLIC_SIMULATION_BUDGET.sessionMs + 1);
    const raf = vi.mocked(requestAnimationFrame).mock.calls[0]![0];
    raf(PUBLIC_SIMULATION_BUDGET.sessionMs + 1);
    expect(controller.dispose).toHaveBeenCalled();
    expect(stop).toHaveBeenCalledWith(expect.stringContaining('Время просмотра'));
    host.dispose();
  });
  it('uses exactly published saved source and keeps transient inputs out of immutable artifact', () => {
    const { host, source, controller } = setup();
    const frozen = JSON.stringify(source);
    expect(controller.start).toHaveBeenCalledWith(
      'publication:' + source.provenance.publicationId + ':1',
      expect.anything(),
      expect.anything(),
    );
    host.input('button', { state: true });
    host.input('button', { state: false });
    expect(controller.update).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(source)).toBe(frozen);
    expect(publicSimulationDocument(source).components[1]!.stateProperties?.arduinoSource).toBe(
      source.components[1]!.stateProperties?.arduinoSource,
    );
    host.dispose();
    expect(host.port.getSnapshot().observation).toBeNull();
    expect(host.input('button', { state: true })).toBeNull();
  });
  it('deduplicates releases and invalid controls before enqueueing', () => {
    const { host, controller } = setup();
    host.input('button', { state: false });
    host.input('uno', { state: true });
    host.input('button', { wiperPosition: NaN });
    expect(controller.update).not.toHaveBeenCalled();
    host.input('button', { state: true });
    host.input('button', { state: false });
    host.input('button', { state: false });
    expect(controller.update).toHaveBeenCalledTimes(2);
    host.dispose();
  });
  it('cancels the whole generation on flood instead of dropping a release in a live worker', () => {
    const { host, controller, stop, callbacks } = setup();
    for (let i = 0; i <= PUBLIC_SIMULATION_BUDGET.inputsPerSecond; i++)
      host.input('button', { state: i % 2 === 0 });
    expect(controller.update).toHaveBeenCalledTimes(PUBLIC_SIMULATION_BUDGET.inputsPerSecond);
    expect(controller.dispose).toHaveBeenCalled();
    expect(stop).toHaveBeenCalledWith(expect.stringContaining('Слишком много'));
    expect(callbacks.readHostHorizonMicroseconds!()).toBeNull();
    expect(host.port.getSnapshot().committed).toBeNull();
  });
  it('ignores late generation callbacks after stop and clears presentation leases', () => {
    const { host, callbacks, stop } = setup();
    host.stop();
    callbacks.onInitialReady!(100000);
    callbacks.onFailure(new Error('late') as never);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(host.port.getSnapshot()).toMatchObject({
      observation: null,
      committed: null,
      preparation: null,
      rollback: null,
    });
  });
});
it('keeps the published block graph out of simulation inputs without changing the source', () => {
  const source = artifact();
  const blocks = JSON.stringify({ blocks: { languageVersion: 0, blocks: [{ type: 'asa_loop' }] } });
  const component = source.components[1]!;
  const withBlocks = {
    ...source,
    components: [
      source.components[0]!,
      {
        ...component,
        stateProperties: {
          ...component.stateProperties,
          arduinoCodeMode: 'blocks',
          arduinoBlocks: blocks,
        },
      },
    ],
  } as ElectronicsSimulationArtifact;
  const document = publicSimulationDocument(withBlocks);
  expect(document.components[1]!.stateProperties).not.toHaveProperty('arduinoBlocks');
  expect(document.components[1]!.stateProperties?.arduinoSource).toBe(
    component.stateProperties?.arduinoSource,
  );
  expect(withBlocks.components[1]!.stateProperties?.arduinoBlocks).toBe(blocks);
});
