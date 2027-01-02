import * as engine from '@asa-lab/electronics/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  discardElapsedObservation,
  evaluateDedicatedSimulationWorkerRequest,
  evaluateSimulationWorkerRequestBatched,
  prepareDedicatedSimulationWorkerWake,
} from '../simulation-worker-evaluator';
import {
  ELECTRONICS_SIMULATION_ENGINE_REVISION,
  ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
  type SimulationAdvanceRequest,
  type SimulationPrepareRequest,
} from '../simulation-worker-protocol';

function zero(): SimulationAdvanceRequest {
  return {
    kind: 'advance',
    protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
    engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
    projectSessionId: 'project',
    generationId: 1,
    requestId: 'zero',
    requestedHorizonMicroseconds: 0,
    state: engine.resetElectronicsTimedState(),
    document: {
      schemaVersion: 4,
      components: [
        {
          id: 'uno',
          kind: 'visual',
          componentTypeId: 'arduino-uno',
          pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
          value: 5,
          position: { x: 0, y: 0 },
          stateProperties: {
            arduinoSource:
              'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);delay(30);digitalWrite(13,LOW);delay(30);}',
          },
        },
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
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: true, maxIterations: 24 },
    },
  };
}

// Vitest has no native Worker clock. Instrument only the private prefix,
// and execute every granted horizon through the real canonical session.
function setup() {
  const owner = engine.createElectronicsWorkerElectricalTemplateOwner();
  const dispose = vi.fn();
  const claim = vi.fn();
  const prepare = vi
    .spyOn(engine, 'prepareDedicatedElectronicsSleepingWake')
    .mockImplementation((document, lower, options) => ({
      dispose,
      claim(actual) {
        claim(actual);
        if (actual < lower.requestedHorizonMicroseconds) return null;
        const session = engine.createElectronicsAdvanceSession(
          document,
          { ...lower, requestedHorizonMicroseconds: actual },
          options,
        );
        return {
          ...session,
          presentationLayout: () => undefined,
          stepThroughOwnedPauses: () => ({ timed: session.step(), sliceExhausted: false }),
        };
      },
    }));
  const start = async (current = () => true) => {
    const request = zero();
    const response = await evaluateDedicatedSimulationWorkerRequest(request, current, owner);
    expect(prepare).not.toHaveBeenCalled();
    if (!response?.ok || response.kind !== 'advance') throw Error('Missing initial response');
    expect(response.advance.committedHorizonMicroseconds).toBe(0);
    expect(response.advance.ledTemporal?.components[0]?.samples[0]?.brightness).toBe(0);
    await Promise.resolve();
    const hint: SimulationPrepareRequest = {
      ...request,
      kind: 'prepare-advance',
      state: response.advance.state,
      requestId: 'grant',
      requestedHorizonMicroseconds: 1,
    };
    return hint;
  };
  return { owner, prepare, start, claim, dispose };
}

afterEach(() => vi.restoreAllMocks());

describe('Arduino startup observation', () => {
  it('delivers H0 first and imports its checkpoint once without granting a future instruction', async () => {
    const { owner, prepare, start, claim } = setup();
    const hint = await start();
    expect(prepare).toHaveBeenCalledOnce();
    expect(prepare.mock.calls[0]![1]).toEqual({
      requestedHorizonMicroseconds: 1,
      state: hint.state,
    });
    const wake = prepareDedicatedSimulationWorkerWake(structuredClone(hint), owner)!;
    expect(prepare).toHaveBeenCalledOnce();
    expect(claim).not.toHaveBeenCalled();
    const actual: SimulationAdvanceRequest = {
      ...hint,
      kind: 'advance',
      requestId: 'one',
      preparedRequestId: 'grant',
      requestedHorizonMicroseconds: 800,
    };
    const response = await wake.evaluate(actual, () => true);
    const canonical = await evaluateSimulationWorkerRequestBatched(actual, () => true);
    expect(claim).toHaveBeenCalledExactlyOnceWith(800);
    if (
      !response?.ok ||
      response.kind !== 'advance' ||
      !canonical?.ok ||
      canonical.kind !== 'advance'
    )
      throw Error('Missing first result');
    expect(response.advance).toEqual(canonical.advance);
    expect(response.advance.ledTemporal?.components[0]?.samples).toContainEqual(
      expect.objectContaining({ atMicroseconds: 2, brightness: expect.any(Number) }),
    );
    expect(response.advance.ledTemporal?.components[0]?.samples.at(-1)?.brightness).toBeGreaterThan(
      0,
    );
    prepareDedicatedSimulationWorkerWake(hint, owner)?.dispose();
    expect(prepare).toHaveBeenCalledTimes(2);
    owner.dispose();
  });

  it.each(['document', 'state', 'project', 'generation', 'horizon'] as const)(
    'disposes the stale prefix after a changed %s',
    async (change) => {
      const { owner, prepare, start, claim, dispose } = setup();
      const hint = await start();
      const changed = {
        document: { document: { ...hint.document, annotations: [] } },
        state: { state: engine.resetElectronicsTimedState() },
        project: { projectSessionId: 'another' },
        generation: { generationId: 2 },
        horizon: { requestedHorizonMicroseconds: 2 },
      }[change];
      const wake = prepareDedicatedSimulationWorkerWake({ ...hint, ...changed }, owner);
      expect(dispose).toHaveBeenCalledOnce();
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(claim).not.toHaveBeenCalled();
      wake?.dispose();
      owner.dispose();
    },
  );

  it('imports the next short delay during delivery but requires its own live grant', async () => {
    const { owner, prepare, claim } = setup();
    const start = zero();
    const board = start.document.components[0]!;
    const document = {
      ...start.document,
      components: [
        {
          ...board,
          stateProperties: {
            arduinoSource:
              'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);delay(20);digitalWrite(13,LOW);delay(20);}',
          },
        },
        ...start.document.components.slice(1),
      ],
    };
    const positive = { ...start, document, requestedHorizonMicroseconds: 1_000 };
    const first = await evaluateDedicatedSimulationWorkerRequest(positive, () => true, owner);
    if (!first?.ok || first.kind !== 'advance') throw Error('missing first pulse');
    expect(prepare).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(prepare).toHaveBeenCalledOnce();
    expect(claim).not.toHaveBeenCalled();
    const target = prepare.mock.calls[0]![1].requestedHorizonMicroseconds;
    expect(target).toBeGreaterThan(20_000);
    const hint: SimulationPrepareRequest = {
      ...positive,
      kind: 'prepare-advance',
      state: first.advance.state,
      requestId: 'next',
      requestedHorizonMicroseconds: target,
    };
    const wake = prepareDedicatedSimulationWorkerWake(structuredClone(hint), owner)!;
    expect(prepare).toHaveBeenCalledOnce();
    const actual: SimulationAdvanceRequest = {
      ...hint,
      kind: 'advance',
      requestId: 'new',
      preparedRequestId: 'next',
      requestedHorizonMicroseconds: target + 500,
    };
    expect(wake.evaluate({ ...actual, preparedRequestId: 'stale' }, () => true)).toBeNull();
    const response = await wake.evaluate(actual, () => true);
    const canonical = await evaluateSimulationWorkerRequestBatched(actual, () => true);
    expect(claim).toHaveBeenCalledExactlyOnceWith(target + 500);
    if (
      !response?.ok ||
      response.kind !== 'advance' ||
      !canonical?.ok ||
      canonical.kind !== 'advance'
    )
      throw Error('missing edge');
    expect(response.advance).toEqual(canonical.advance);
    owner.dispose();
  });

  it.each(['same', 'project', 'edit', 'input', 'stop'] as const)(
    'uses the mixed import only for an identical successor (%s)',
    async (mode) => {
      const { owner, prepare, claim, dispose } = setup();
      const start = zero();
      const document: SimulationAdvanceRequest['document'] = {
        ...start.document,
        components: [
          start.document.components[0]!,
          {
            ...start.document.components[1]!,
            kind: 'seven-segment' as const,
            componentTypeId: 'seven-segment-display',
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
      };
      const request = { ...start, document };
      const first = await evaluateDedicatedSimulationWorkerRequest(request, () => true, owner);
      if (!first?.ok || first.kind !== 'advance' || first.advance.executionStatus !== 'ready')
        throw Error(JSON.stringify(first).slice(0, 350));
      expect(first.advance.state.continuation?.clockProfileId).toBe('electrothermal-v1');
      await Promise.resolve();
      expect(prepare).toHaveBeenCalledOnce();
      expect(claim).not.toHaveBeenCalled();
      const next: SimulationAdvanceRequest = {
        ...request,
        requestId: 'display',
        state: first.advance.state,
        requestedHorizonMicroseconds: 1_000,
        ...(mode === 'input'
          ? {
              inputEvents: [
                { atMicroseconds: 1, targetId: 'uno', operation: 'serialRx', payload: 'F' },
              ],
            }
          : {}),
        ...(mode === 'edit' ? { document: { ...document, annotations: [] } } : {}),
        ...(mode === 'project' ? { projectSessionId: 'other' } : {}),
      };
      const response = await evaluateDedicatedSimulationWorkerRequest(
        structuredClone(next),
        () => mode !== 'stop',
        owner,
      );
      if (mode === 'same') {
        expect(claim).toHaveBeenCalledExactlyOnceWith(1_000);
        expect(response?.ok && response.metrics.preparedComputeMs).toEqual(expect.any(Number));
      } else {
        expect(claim).not.toHaveBeenCalled();
        expect(dispose).toHaveBeenCalledOnce();
      }
      const canonical = await evaluateSimulationWorkerRequestBatched(next, () => mode !== 'stop');
      if (mode === 'stop') expect(response).toBeNull();
      else {
        if (
          !response?.ok ||
          response.kind !== 'advance' ||
          !canonical?.ok ||
          canonical.kind !== 'advance'
        )
          throw Error('missing scan');
        expect(response.advance).toEqual(canonical.advance);
      }
      owner.dispose();
    },
  );

  it('ignores a stale generation after H0 has been sent', async () => {
    const { owner, prepare } = setup();
    let active = true;
    const reply = await evaluateDedicatedSimulationWorkerRequest(zero(), () => active, owner);
    expect(reply?.ok).toBe(true);
    active = false;
    await Promise.resolve();
    expect(prepare).not.toHaveBeenCalled();
    owner.dispose();
  });

  it('discards a revoked import even when the preparation fields did not change', async () => {
    const { owner, prepare, start, claim, dispose } = setup();
    let active = true;
    const hint = await start(() => active);
    active = false;
    const wake = prepareDedicatedSimulationWorkerWake(hint, owner);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledOnce();
    expect(claim).not.toHaveBeenCalled();
    wake?.dispose();
    owner.dispose();
  });

  it.each([1, 800, 1_000])(
    'claims the private H0 import once at %i elapsed microseconds',
    async (elapsed) => {
      const { owner, start, prepare, claim } = setup();
      const hint = await start();
      expect(prepare).toHaveBeenCalledOnce();
      expect(claim).not.toHaveBeenCalled();
      const request: SimulationAdvanceRequest = {
        ...structuredClone(hint),
        kind: 'advance',
        requestId: 'first',
        preparedRequestId: 'zero',
        requestedHorizonMicroseconds: elapsed,
      };
      const response = await evaluateDedicatedSimulationWorkerRequest(request, () => true, owner);
      const canonical = await evaluateSimulationWorkerRequestBatched(request, () => true);
      expect(claim).toHaveBeenCalledExactlyOnceWith(elapsed);
      expect(prepare).toHaveBeenCalledOnce();
      if (
        !response?.ok ||
        response.kind !== 'advance' ||
        !canonical?.ok ||
        canonical.kind !== 'advance'
      )
        throw Error('Missing first result');
      expect(response.metrics.preparedComputeMs).toEqual(expect.any(Number));
      expect(response.advance).toEqual(canonical.advance);
      const replay = await evaluateDedicatedSimulationWorkerRequest(request, () => true, owner);
      expect(replay?.ok && replay.metrics.preparedComputeMs).toBeUndefined();
      expect(claim).toHaveBeenCalledOnce();
      owner.dispose();
    },
  );

  it.each([
    'stale',
    'zero',
    'beyond',
    'input',
    'document',
    'state',
    'project',
    'generation',
    'stop',
    'failed-import',
  ] as const)('does not claim the H0 import after %s', async (mode) => {
    const { owner, start, prepare, claim, dispose } = setup();
    if (mode === 'failed-import') prepare.mockImplementationOnce(() => null);
    const hint = await start();
    const request: SimulationAdvanceRequest = {
      ...hint,
      kind: 'advance',
      requestId: 'first',
      preparedRequestId: mode === 'stale' ? 'unknown' : 'zero',
      requestedHorizonMicroseconds: mode === 'zero' ? 0 : mode === 'beyond' ? 1_001 : 800,
      ...(mode === 'input'
        ? {
            inputEvents: [
              { operation: 'serialRx', payload: 'F', atMicroseconds: 1, targetId: 'uno' },
            ],
          }
        : {}),
      ...(mode === 'document' ? { document: { ...hint.document, annotations: [] } } : {}),
      ...(mode === 'state' ? { state: engine.resetElectronicsTimedState() } : {}),
      ...(mode === 'project' ? { projectSessionId: 'other' } : {}),
      ...(mode === 'generation' ? { generationId: 2 } : {}),
    };
    const response = await evaluateDedicatedSimulationWorkerRequest(
      request,
      () => mode !== 'stop',
      owner,
    );
    expect(claim).not.toHaveBeenCalled();
    if (mode !== 'failed-import') expect(dispose).toHaveBeenCalledOnce();
    if (mode === 'stop') expect(response).toBeNull();
    else {
      const canonical = await evaluateSimulationWorkerRequestBatched(request, () => true);
      if (
        !response?.ok ||
        response.kind !== 'advance' ||
        !canonical?.ok ||
        canonical.kind !== 'advance'
      )
        throw Error('Missing ordinary fallback');
      expect(response.metrics.preparedComputeMs).toBeUndefined();
      expect(response.advance).toEqual(canonical.advance);
    }
    owner.dispose();
  });

  it('revokes an unused H0 import only for the matching discard', async () => {
    const { owner, start, dispose, claim } = setup();
    const hint = await start();
    discardElapsedObservation(owner, 'other');
    expect(dispose).not.toHaveBeenCalled();
    discardElapsedObservation(owner, 'zero');
    discardElapsedObservation(owner, 'zero');
    expect(dispose).toHaveBeenCalledOnce();
    const next = await evaluateDedicatedSimulationWorkerRequest(
      {
        ...hint,
        kind: 'advance',
        requestId: 'resumed',
        preparedRequestId: 'zero',
        requestedHorizonMicroseconds: 400,
      },
      () => true,
      owner,
    );
    expect(claim).not.toHaveBeenCalled();
    expect(next).toMatchObject({ ok: true, advance: { committedHorizonMicroseconds: 400 } });
    expect(next?.ok && next.metrics.preparedComputeMs).toBeUndefined();
    owner.dispose();
  });

  it('disposes an unused prefix when the next request has no preparation', async () => {
    const { owner, start, claim, dispose } = setup();
    const hint = await start();
    const request: SimulationAdvanceRequest = {
      ...hint,
      kind: 'advance',
      requestId: 'without-grant',
      requestedHorizonMicroseconds: 400,
    };
    const next = await evaluateDedicatedSimulationWorkerRequest(request, () => true, owner);
    expect(dispose).toHaveBeenCalledOnce();
    expect(claim).not.toHaveBeenCalled();
    expect(next).toMatchObject({ ok: true, advance: { committedHorizonMicroseconds: 400 } });
    expect(next?.ok && next.metrics.preparedComputeMs).toBeUndefined();
    owner.dispose();
  });

  it('falls back to normal preparation after failure without changing the grant checks', async () => {
    const { owner, prepare, start, claim } = setup();
    prepare.mockImplementationOnce(() => {
      throw Error('warmup unavailable');
    });
    const hint = await start();
    const wake = prepareDedicatedSimulationWorkerWake(hint, owner)!;
    expect(prepare).toHaveBeenCalledTimes(2);
    const request: SimulationAdvanceRequest = {
      ...hint,
      kind: 'advance',
      requestId: 'one',
      preparedRequestId: 'zero',
    };
    expect(wake.evaluate(request, () => true)).toBeNull();
    expect(
      wake.evaluate(
        {
          ...request,
          preparedRequestId: 'grant',
          inputEvents: [
            { operation: 'serialRx', payload: 'x', atMicroseconds: 1, targetId: 'uno' },
          ],
        },
        () => true,
      ),
    ).toBeNull();
    expect(claim).not.toHaveBeenCalled();
    wake.dispose();
    owner.dispose();
  });
});
