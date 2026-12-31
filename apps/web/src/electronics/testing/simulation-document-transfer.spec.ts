import { expect, it, vi } from 'vitest';
import { ElectronicsSimulationWorkerClient } from '../simulation-worker-client';
import { resetElectronicsTimedState } from '@asa-lab/electronics/engine';
import {
  liveDocumentReceiver,
  liveDocumentSender,
  type DocumentMessage,
  ELECTRONICS_SIMULATION_ENGINE_REVISION,
  ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
  type SimulationAdvanceRequest,
  type ElectronicsSimulationWorkerResponse,
} from '../simulation-worker-protocol';

function tick(): SimulationAdvanceRequest {
  return {
    protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
    engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
    projectSessionId: 'clock',
    generationId: 7,
    kind: 'advance',
    requestId: 'full',
    requestedHorizonMicroseconds: 25000,
    state: resetElectronicsTimedState(),
    document: {
      schemaVersion: 4,
      components: [
        {
          id: 'digit',
          kind: 'seven-segment',
          componentTypeId: 'seven-segment-display',
          position: { x: 120, y: 0 },
          value: 0,
          variantId: 'seven-segment-display',
          pinIds: [
            'top-1',
            'top-2',
            'top-3',
            'top-4',
            'top-5',
            'bottom-1',
            'bottom-2',
            'bottom-3',
            'bottom-4',
            'bottom-5',
          ],
          internalConnections: [['top-3', 'bottom-3']],
          stateProperties: { commonMode: 'common-cathode', segmentColor: 'red' },
        },
      ],
      connections: [],
      simulation: { running: false, maxIterations: 24 },
      viewport: { x: 0, y: 0, zoom: 1 },
    },
  };
}

it('keeps individual LED timing messages self-contained', () => {
  const messages: DocumentMessage[] = [];
  const send = liveDocumentSender((m) => messages.push(m));
  const request = tick();
  request.document.components = [
    { id: 'led', kind: 'led', componentTypeId: 'led-5mm', position: { x: 0, y: 0 }, value: 0 },
  ];
  send(request);
  send({ ...request, requestId: 'another' });
  expect(messages.map((m) => 'document' in m)).toEqual([true, true]);
});

function pair() {
  const messages: DocumentMessage[] = [];
  const send = liveDocumentSender((m) => messages.push(structuredClone(m)));
  const first = tick();
  const next = {
    ...first,
    requestId: 'second',
    requestedHorizonMicroseconds: 50000,
    clockThroughMicroseconds: 75000,
    inputEvents: [
      {
        targetId: 'knob',
        operation: 'wiperPosition' as const,
        atMicroseconds: 25001,
        payload: 1,
      },
    ],
  };
  send(first);
  send(next);
  const [full, ref] = messages;
  if (!full || !ref || !('documentRequestId' in ref))
    throw new Error('Expected full and compact messages');
  return { first, next, full, ref, messages, send };
}

it('copies a live circuit once, preserving input, state and both clock boundaries', () => {
  const { first, next, full, ref, send, messages } = pair();
  const receive = liveDocumentReceiver();
  expect(ref).not.toHaveProperty('document');
  expect(receive(full)).toStrictEqual(first);
  expect(receive(ref)).toStrictEqual(next);
  for (let i = 0; i < 100; i++) {
    const request = { ...next, requestId: 'tick-' + i, inputEvents: [] };
    send(request);
    expect(receive(messages.at(-1)!)).toStrictEqual(request);
  }
  expect(messages.filter((m) => 'document' in m)).toHaveLength(1);
});

it('replaces the full snapshot on document, session and generation changes', () => {
  const { first, full, ref, send, messages } = pair();
  const receive = liveDocumentReceiver();
  receive(full);
  let request = first;
  for (const change of [
    {
      document: {
        ...first.document,
        simulation: { ...first.document.simulation, maxIterations: 32 },
      },
    },
    { projectSessionId: 'other' },
    { generationId: 8 },
  ]) {
    request = { ...request, ...change, requestId: String(messages.length) };
    send(request);
    expect(messages.at(-1)).toStrictEqual(request);
    expect(receive(messages.at(-1)!)).toStrictEqual(request);
    expect(() => receive(ref)).toThrow('stale circuit');
  }
});

it('rejects references across workers, lifetimes and cancellations', () => {
  const { first, full, ref } = pair();
  expect(() => liveDocumentReceiver()(ref)).toThrow('stale circuit');
  for (const change of [
    { projectSessionId: 'other' },
    { generationId: 8 },
    { documentRequestId: 'unrelated' },
    { document: first.document },
  ]) {
    const receive = liveDocumentReceiver();
    receive(full);
    expect(() => receive({ ...ref, ...change })).toThrow('stale circuit');
  }
  for (const kind of ['preflight', 'cancel-generation'] as const) {
    const receive = liveDocumentReceiver();
    receive(full);
    receive({ ...first, kind });
    expect(() => receive(ref)).toThrow('stale circuit');
  }
});

it('executes compact advances in the dedicated Worker and replaces the sketch on edit', async () => {
  const circuit = tick().document;
  circuit.components.unshift({
    id: 'uno',
    kind: 'visual',
    componentTypeId: 'arduino-uno',
    pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
    position: { x: 0, y: 0 },
    value: 5,
    stateProperties: {
      arduinoSource:
        'void setup(){ pinMode(13, OUTPUT); } void loop(){ digitalWrite(13,HIGH); delay(100); }',
    },
  });
  const changed = structuredClone(circuit);
  changed.components[0]!.stateProperties = {
    arduinoSource:
      'void setup(){ pinMode(13, OUTPUT); } void loop(){ digitalWrite(13,LOW); delay(100); }',
  };
  const scope = {
    onmessage: null as ((event: MessageEvent<DocumentMessage>) => void) | null,
    postMessage: (data: ElectronicsSimulationWorkerResponse) =>
      deliver?.({
        data: structuredClone(data),
      } as MessageEvent<ElectronicsSimulationWorkerResponse>),
  };
  const full: boolean[] = [];
  let deliver: ((event: MessageEvent<ElectronicsSimulationWorkerResponse>) => void) | undefined;
  class LocalWorker {
    onmessage: ((event: MessageEvent<ElectronicsSimulationWorkerResponse>) => void) | null = null;
    constructor() {
      deliver = (event) => this.onmessage?.(event);
    }
    postMessage(data: DocumentMessage) {
      if (data.kind === 'advance') full.push('document' in data);
      scope.onmessage!({ data: structuredClone(data) } as MessageEvent<DocumentMessage>);
    }
    terminate() {
      deliver = undefined;
    }
  }
  vi.stubGlobal('self', scope);
  vi.stubGlobal('Worker', LocalWorker);
  try {
    await import('../simulation.worker');
    const run = async (client: ElectronicsSimulationWorkerClient) => {
      try {
        const generation = client.beginGeneration('live');
        const base = await client.advance(generation, circuit, resetElectronicsTimedState(), 25000);
        const first = await client.advance(generation, circuit, base.state, 50000);
        const edited = await client.advance(generation, changed, first.state, 75000);
        const last = await client.advance(generation, changed, edited.state, 100000);
        expect([base, first, edited, last].map((step) => step.executionStatus)).toEqual(
          Array(4).fill('ready'),
        );
        return [base, first, edited, last];
      } finally {
        client.dispose();
      }
    };
    const ordinary = await run(new ElectronicsSimulationWorkerClient());
    expect(full.splice(0)).toEqual([true, true, true, true]);
    // Both clients use the same test scope. Generation one was cancelled on dispose.
    const editor = ElectronicsSimulationWorkerClient.forLiveController();
    editor.cancelActiveGeneration();
    const live = await run(editor);
    expect(live).toStrictEqual(ordinary);
    expect(full).toEqual([true, false, true, false]);
  } finally {
    vi.unstubAllGlobals();
  }
});
