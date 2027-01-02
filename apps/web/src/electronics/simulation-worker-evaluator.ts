import {
  advanceElectronicsToHorizon,
  createElectronicsAdvanceSession,
  openDedicatedElectronicsAdvanceSession,
  prepareDedicatedElectronicsSleepingWake,
  prepareElectronicsSnapshot,
  projectElectronicsArduinoSerial,
  createElectronicsWorkerElectricalTemplateOwner,
  type ElectronicsTimedAdvanceResult,
} from '@asa-lab/electronics/engine';
import { simulationInputDigest, simulationModelSetDigest } from '@asa-lab/electronics/simulation';
import type { SchematicDocument, SolveResult } from '../api';
import type { SimulationKernel } from './simulation-worker-kernel';
import { calculateSimulationPreflight } from './live-simulation';
import { acknowledgedArduinoWake, type ArduinoWakeSnapshot } from './live-simulation-arduino-wake';
import {
  ELECTRONICS_SIMULATION_ENGINE_REVISION,
  ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
  completeClockObservation,
  type ElectronicsSimulationWorkerResponse,
  type SimulationAdvanceRequest,
  type SimulationPreflightRequest,
  type SimulationPrepareRequest,
  type SimulationDiscardPreparation,
  type SimulationTimedAdvancePayload,
} from './simulation-worker-protocol';

type EvaluationRequest = SimulationPreflightRequest | SimulationAdvanceRequest;
type ElectricalTemplateOwner = ReturnType<typeof createElectronicsWorkerElectricalTemplateOwner>;
const yieldWorkerTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export const asaSimulationKernel: SimulationKernel<ElectricalTemplateOwner> = {
  open: createElectronicsWorkerElectricalTemplateOwner,
  close: (owner) => owner.dispose(),
  discard: discardElapsedObservation,
  inspect: evaluateSimulationWorkerRequest,
  advance: evaluateDedicatedSimulationWorkerRequest,
  prepare: prepareDedicatedSimulationWorkerWake,
  sameState: sameMessageData,
  handoff(source, destination) {
    // A drive poll may have funded one more step before the editor stalled.
    // The autonomous clock must claim that ticket instead of solving it again.
    const ticket = elapsed.get(source);
    if (!ticket) return;
    elapsed.delete(source);
    elapsed.set(destination, ticket);
  },
};

function failure(
  request: EvaluationRequest,
  code: Extract<ElectronicsSimulationWorkerResponse, { ok: false }>['code'],
  message: string,
): ElectronicsSimulationWorkerResponse {
  return {
    protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
    requestId: request.requestId,
    generationId: request.generationId,
    projectSessionId: request.projectSessionId,
    ok: false,
    code,
    message,
  };
}

type WorkerLayout = { readonly topologySignature: string; readonly arduino: boolean };

function presentationResult(
  document: SchematicDocument,
  timed: ElectronicsTimedAdvanceResult,
  layout?: WorkerLayout,
): SolveResult | null {
  if (timed.executionStatus !== 'ready' || !timed.observation) return null;
  const continuation = timed.state.continuation;
  const topologySignature =
    layout?.topologySignature ?? prepareElectronicsSnapshot(document).topologySignature;
  const arduino =
    layout?.arduino ??
    document.components.some((component) => component.componentTypeId === 'arduino-uno');
  const transient = continuation?.clockProfileId !== 'dc-inputs-v1';
  return {
    solved: timed.observation.solved,
    status: timed.observation.solved ? 'solved' : 'invalid',
    current: timed.observation.current,
    // The dedicated session is the sole owner of this final observation.
    // postMessage makes the detached UI copy, including every board hole.
    // In-process callers still receive independent mutable projections.
    components: (layout
      ? timed.observation.components
      : structuredClone(timed.observation.components)) as SolveResult['components'],
    nodes: layout
      ? (timed.observation.nodes as SolveResult['nodes'])
      : timed.observation.nodes.map((node) => ({ ...node, terminals: [...node.terminals] })),
    diagnostics: (layout
      ? timed.observation.diagnostics
      : structuredClone(timed.observation.diagnostics)) as SolveResult['diagnostics'],
    iterations: timed.observation.iterations,
    numericalResidual: timed.observation.numericalResidual,
    numericalTolerance: timed.observation.numericalTolerance,
    quality: timed.observation.quality,
    topologySignature,
    ...(continuation ? { simulationInputDigest: continuation.documentDigest } : {}),
    solverRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
    ...(continuation ? { modelSetDigest: continuation.modelSetDigest } : {}),
    analysis: {
      electricalMode: transient ? 'transient' : 'dc',
      controllerRuntime: arduino ? 'arduino' : 'none',
    },
  };
}

function advancePayload(
  document: SchematicDocument,
  timed: ElectronicsTimedAdvanceResult,
  layout?: WorkerLayout,
): SimulationTimedAdvancePayload {
  return {
    executionStatus: timed.executionStatus,
    requestedHorizonMicroseconds: timed.requestedHorizonMicroseconds,
    committedHorizonMicroseconds: timed.committedHorizonMicroseconds,
    state: timed.state,
    result: presentationResult(document, timed, layout),
    ...(timed.observation?.ledTemporal ? { ledTemporal: timed.observation.ledTemporal } : {}),
    serial: projectElectronicsArduinoSerial(timed.state),
    diagnostics: timed.diagnostics,
  };
}

export function evaluateSimulationWorkerRequest(
  request: EvaluationRequest,
): ElectronicsSimulationWorkerResponse {
  if (request.protocolVersion !== ELECTRONICS_SIMULATION_WORKER_PROTOCOL) {
    return failure(request, 'protocol-mismatch', 'Electronics Worker protocol version mismatch.');
  }
  if (request.engineRevision !== ELECTRONICS_SIMULATION_ENGINE_REVISION) {
    return failure(
      request,
      'solver-mismatch',
      'Requested Electronics solver revision is unavailable.',
    );
  }
  if (
    request.kind === 'advance' &&
    (!Number.isSafeInteger(request.requestedHorizonMicroseconds) ||
      request.requestedHorizonMicroseconds < 0)
  ) {
    return failure(
      request,
      'invalid-request',
      'Requested Electronics horizon must be a non-negative safe integer microsecond value.',
    );
  }

  const startedAt = globalThis.performance.now();
  try {
    if (request.kind === 'preflight') {
      const prepared = prepareElectronicsSnapshot(request.document);
      const result = calculateSimulationPreflight(request.document, 0);
      if (!result.simulationInputDigest || !result.topologySignature) {
        return failure(request, 'internal', 'Electronics solver omitted required result metadata.');
      }
      if (
        ELECTRONICS_SIMULATION_ENGINE_REVISION !== result.solverRevision ||
        simulationModelSetDigest() !== result.modelSetDigest ||
        prepared.topologySignature !== result.topologySignature ||
        simulationInputDigest(request.document, 0) !== result.simulationInputDigest
      ) {
        return failure(
          request,
          'internal',
          'Electronics engine facade diverged from Worker preflight identity.',
        );
      }
      return {
        protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
        requestId: request.requestId,
        generationId: request.generationId,
        projectSessionId: request.projectSessionId,
        ok: true,
        kind: 'preflight',
        result,
        metrics: {
          computeMs: globalThis.performance.now() - startedAt,
          solverRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
          executionStatus: 'preflight',
          simulationInputDigest: result.simulationInputDigest,
          topologySignature: result.topologySignature,
        },
      };
    }

    const timed = advanceElectronicsToHorizon(request.document, {
      requestedHorizonMicroseconds: request.requestedHorizonMicroseconds,
      state: request.state,
      ...(request.inputEvents ? { inputEvents: request.inputEvents } : {}),
    });
    return timedResponse(request, timed, globalThis.performance.now() - startedAt);
  } catch (error) {
    return failure(
      request,
      'internal',
      error instanceof Error ? error.message : 'Electronics simulation evaluation failed.',
    );
  }
}

function timedResponse(
  request: SimulationAdvanceRequest,
  timed: ElectronicsTimedAdvanceResult,
  computeMs: number,
  preparedComputeMs?: number,
  layout?: WorkerLayout,
): ElectronicsSimulationWorkerResponse {
  const projectionStarted = globalThis.performance.now();
  const advance = advancePayload(request.document, timed, layout);
  return {
    protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
    requestId: request.requestId,
    generationId: request.generationId,
    projectSessionId: request.projectSessionId,
    ok: true,
    kind: 'advance',
    advance,
    metrics: {
      computeMs: computeMs + globalThis.performance.now() - projectionStarted,
      ...(preparedComputeMs === undefined ? {} : { preparedComputeMs }),
      solverRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
      executionStatus: timed.executionStatus,
      requestedHorizonMicroseconds: timed.requestedHorizonMicroseconds,
      committedHorizonMicroseconds: timed.committedHorizonMicroseconds,
      ...(timed.state.continuation
        ? { simulationInputDigest: timed.state.continuation.documentDigest }
        : {}),
      ...(advance.result?.topologySignature
        ? { topologySignature: advance.result.topologySignature }
        : {}),
    },
  };
}

/** Continue fixed canonical batches privately; only a complete request is published. */
export function evaluateSimulationWorkerRequestBatched(
  request: EvaluationRequest,
  isCurrent: () => boolean,
  yieldControl: () => Promise<void> = yieldWorkerTask,
  electricalTemplateOwner?: ElectricalTemplateOwner,
): Promise<ElectronicsSimulationWorkerResponse | null> {
  return evaluateBatches(request, isCurrent, yieldControl, electricalTemplateOwner);
}

interface PreparedWorkerAdvance {
  readonly session: NonNullable<ReturnType<typeof openDedicatedElectronicsAdvanceSession>>;
  readonly computeMs: number;
}

/** Accept only byte-equivalent plain transport data. Unknown object shapes take the ordinary path. */
function sameMessageData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  // Jumpers can share a vertices array. Reuse a completed pair only if the
  // alias is identical on both sides. A back edge to an active pair is a cycle.
  const stack: [object, object, true?][] = [[left, right]];
  const leftVisited = new WeakMap<object, object | null>();
  const rightVisited = new WeakSet<object>();
  while (stack.length) {
    const [a, b, done] = stack.pop()!;
    if (done) {
      leftVisited.set(a, b);
      continue;
    }
    const seen = leftVisited.get(a);
    if (seen === b) continue;
    if (seen !== undefined || rightVisited.has(b)) return false;
    leftVisited.set(a, null);
    stack.push([a, b, true]);
    rightVisited.add(b);
    const prototype = Object.getPrototypeOf(a);
    if (
      (prototype !== Object.prototype && prototype !== Array.prototype) ||
      Object.getPrototypeOf(b) !== prototype
    )
      return false;
    if (Array.isArray(a) && (!Array.isArray(b) || a.length !== b.length)) return false;
    const keys = Object.keys(a),
      otherKeys = Object.keys(b);
    if (keys.length !== otherKeys.length) return false;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      if (key !== otherKeys[i]) return false;
      const x = (a as Record<string, unknown>)[key],
        y = (b as Record<string, unknown>)[key];
      if (Object.is(x, y)) continue;
      if (!x || !y || typeof x !== 'object' || typeof y !== 'object') return false;
      stack.push([x, y]);
    }
  }
  return true;
}

function prepareWake(
  original: SimulationPrepareRequest,
  electricalTemplateOwner: ElectricalTemplateOwner,
) {
  const started = performance.now();
  const expected = structuredClone(original);
  const prefix = prepareDedicatedElectronicsSleepingWake(
    expected.document,
    {
      requestedHorizonMicroseconds: expected.requestedHorizonMicroseconds,
      state: expected.state,
    },
    { observeLedTemporal: true, observeSevenSegmentTemporal: true, electricalTemplateOwner },
  );
  if (!prefix) return null;
  return { expected, prefix, computeMs: performance.now() - started };
}

// Each generation owns its own electrical cache. Keep at most one unclaimed
// import with it and never publish an instruction on this speculative path.
const initialWake = new WeakMap<
  ElectricalTemplateOwner,
  NonNullable<ReturnType<typeof prepareWake>> & { readonly current: () => boolean }
>();

function sameCheckpoint(
  original: SimulationAdvanceRequest | SimulationPrepareRequest,
  expected: SimulationPrepareRequest | SimulationAdvanceRequest,
) {
  return (
    original.generationId === expected.generationId &&
    original.projectSessionId === expected.projectSessionId &&
    original.protocolVersion === expected.protocolVersion &&
    original.engineRevision === expected.engineRevision &&
    sameMessageData(original.document, expected.document) &&
    sameMessageData(original.state, expected.state)
  );
}

function takeWake(original: SimulationPrepareRequest, owner: ElectricalTemplateOwner) {
  const warm = initialWake.get(owner);
  if (warm) {
    initialWake.delete(owner);
    const started = performance.now();
    const { expected, prefix } = warm;
    if (
      warm.current() &&
      original.requestedHorizonMicroseconds === expected.requestedHorizonMicroseconds &&
      sameCheckpoint(original, expected)
    )
      return { expected, prefix, computeMs: warm.computeMs + (performance.now() - started) };
    prefix.dispose();
  }
  return prepareWake(original, owner);
}

/** A one-use prepared session can only evaluate its matching ordinary transport request. */
export function prepareDedicatedSimulationWorkerWake(
  original: SimulationPrepareRequest,
  electricalTemplateOwner: ElectricalTemplateOwner,
) {
  const warm = takeWake(original, electricalTemplateOwner);
  if (!warm) return null;
  const { expected, prefix, computeMs } = warm;
  // Only the controller's actual preparation message can issue this grant.
  const requestId = original.requestId;
  return {
    dispose: prefix.dispose,
    matchesDiscard: (message: SimulationDiscardPreparation) =>
      message.generationId === expected.generationId &&
      message.projectSessionId === expected.projectSessionId &&
      message.preparedRequestId === requestId,
    evaluate(request: SimulationAdvanceRequest, isCurrent: () => boolean) {
      if (!(
        request.kind === 'advance' &&
        request.protocolVersion === ELECTRONICS_SIMULATION_WORKER_PROTOCOL &&
        request.engineRevision === ELECTRONICS_SIMULATION_ENGINE_REVISION &&
        request.preparedRequestId === requestId &&
        request.generationId === expected.generationId &&
        request.projectSessionId === expected.projectSessionId &&
        (request.inputEvents === undefined ||
          (Array.isArray(request.inputEvents) && request.inputEvents.length === 0)) &&
        sameMessageData(request.document, expected.document) &&
        sameMessageData(request.state, expected.state)
      ))
        return null;
      const session = prefix.claim(request.requestedHorizonMicroseconds);
      return session
        ? continueWorker(request, isCurrent, electricalTemplateOwner, { session, computeMs })
        : null;
    },
  };
}

/** Only the dedicated Worker message loop supplies this entry's cancellation callback. */
export function evaluateDedicatedSimulationWorkerRequest(
  request: EvaluationRequest,
  isCurrent: () => boolean,
  electricalTemplateOwner?: ElectricalTemplateOwner,
): Promise<ElectronicsSimulationWorkerResponse | null> {
  let prepared: PreparedWorkerAdvance | undefined;
  const warm = electricalTemplateOwner && initialWake.get(electricalTemplateOwner);
  if (warm && electricalTemplateOwner) {
    initialWake.delete(electricalTemplateOwner);
    // A normal advance is the sole grant. Its request token has already
    // superseded the previous reply, so validate the NEW live token and
    // the entire owned snapshot. Only an import (no ticks) needs no hint id.
    // The first LED slice names the exact H0 reply. It must not claim any
    // later sleeping prefix, even if an old ID is replayed.
    const start = performance.now();
    try {
      if (
        request.kind === 'advance' &&
        isCurrent() &&
        (request.inputEvents === undefined ||
          (Array.isArray(request.inputEvents) && !request.inputEvents.length)) &&
        (warm.expected.state.continuation?.clockProfileId === 'electrothermal-v1'
          ? request.preparedRequestId === undefined
          : warm.expected.state.continuation?.clockProfileId === 'electrothermal-events-v2' &&
            warm.expected.state.continuation.committedHorizonMicroseconds === 0 &&
            warm.expected.requestedHorizonMicroseconds === 1 &&
            !!request.preparedRequestId &&
            request.preparedRequestId === warm.expected.requestId &&
            request.requestId !== request.preparedRequestId &&
            Number.isSafeInteger(request.requestedHorizonMicroseconds) &&
            request.requestedHorizonMicroseconds > 0 &&
            request.requestedHorizonMicroseconds <= 1_000 &&
            request.prepareThroughMicroseconds === undefined &&
            request.clockThroughMicroseconds === undefined &&
            request.streamThroughMicroseconds === undefined) &&
        sameCheckpoint(request, warm.expected)
      ) {
        const session = warm.prefix.claim(request.requestedHorizonMicroseconds);
        if (session)
          prepared = { session, computeMs: warm.computeMs + (performance.now() - start) };
      }
    } finally {
      if (!prepared) warm.prefix.dispose();
    }
  }
  return continueWorker(request, isCurrent, electricalTemplateOwner, prepared);
}

function nextPreparation(advance: SimulationTimedAdvancePayload): number | undefined {
  const committed = advance.committedHorizonMicroseconds;
  if (
    advance.executionStatus !== 'ready' ||
    !advance.result?.solved ||
    !advance.result.quality?.passed ||
    committed !== advance.requestedHorizonMicroseconds
  )
    return;
  const state = advance.state.continuation;
  if (state?.clockProfileId === 'electrothermal-v1') return committed + 1;
  if (
    state?.clockProfileId !== 'electrothermal-events-v2' ||
    !advance.ledTemporal?.components.length
  )
    return;
  if (!committed) return 1;
  const wake = acknowledgedArduinoWake(
    advance,
    JSON.parse(state.serializedState) as ArduinoWakeSnapshot,
    null,
  );
  if (wake?.coalesceIdlePolls && wake.dueMicroseconds <= committed + 25_000)
    return Math.min(wake.dueMicroseconds + 1, committed + 25_000);
  return undefined;
}

// The controller may grant one more *elapsed* observation, never wall time
// beyond the actual host poll. A private result has no effect until the next
// ordinary request names the exact state and horizon. At most one per owner.
type WorkerReply = ElectronicsSimulationWorkerResponse | null;
const elapsed = new WeakMap<
  ElectricalTemplateOwner,
  {
    expected: SimulationAdvanceRequest;
    current: () => boolean;
    reply: Promise<WorkerReply>;
  }
>();

export function discardElapsedObservation(
  owner: ElectricalTemplateOwner,
  discardedRequestId?: string,
) {
  // Before the first LED edge the permission names H0 itself, without a
  // separate prepare-advance message. Revoke only that outstanding import.
  const warm = discardedRequestId && initialWake.get(owner);
  if (
    warm &&
    warm.expected.requestId === discardedRequestId &&
    warm.expected.state.continuation?.clockProfileId === 'electrothermal-events-v2' &&
    warm.expected.state.continuation.committedHorizonMicroseconds === 0
  ) {
    initialWake.delete(owner);
    warm.prefix.dispose();
  }
  const prior = elapsed.get(owner);
  if (!prior) return;
  elapsed.delete(owner);
  prior.current = () => false;
}

function idleAdvance(request: SimulationAdvanceRequest) {
  return (
    request.preparedRequestId === undefined &&
    (request.inputEvents === undefined ||
      (Array.isArray(request.inputEvents) && !request.inputEvents.length))
  );
}

function prepareElapsedObservation(
  request: SimulationAdvanceRequest,
  advance: SimulationTimedAdvancePayload,
  owner: ElectricalTemplateOwner,
  current: () => boolean,
) {
  const from = request.state.continuation?.committedHorizonMicroseconds;
  const to = advance.committedHorizonMicroseconds;
  const horizon = request.prepareThroughMicroseconds;
  if (
    horizon === undefined ||
    !Number.isSafeInteger(horizon) ||
    from === undefined ||
    !Number.isSafeInteger(from) ||
    from <= 0 ||
    request.state.continuation?.clockProfileId !== 'electrothermal-v1' ||
    advance.state.continuation?.clockProfileId !== 'electrothermal-v1' ||
    advance.state.continuation.committedHorizonMicroseconds !== to ||
    !idleAdvance(request) ||
    to !== request.requestedHorizonMicroseconds ||
    to - from !== 25_000 ||
    horizon - to !== 25_000
  )
    return false;
  const expected: SimulationAdvanceRequest = structuredClone({
    protocolVersion: request.protocolVersion,
    engineRevision: request.engineRevision,
    generationId: request.generationId,
    projectSessionId: request.projectSessionId,
    kind: 'advance',
    requestId: request.requestId,
    document: request.document,
    state: advance.state,
    requestedHorizonMicroseconds: horizon,
  });
  // No shared electrical cache, no recursion and no postMessage on this branch.
  const ticket = { expected, current };
  const reply = evaluateBatches(
    expected,
    () => ticket.current(),
    yieldWorkerTask,
    undefined,
    openDedicatedElectronicsAdvanceSession,
  ).catch(() => null);
  elapsed.set(owner, Object.assign(ticket, { reply }));
  return true;
}

function takeElapsedObservation(
  request: EvaluationRequest,
  current: () => boolean,
  owner: ElectricalTemplateOwner,
) {
  const prior = elapsed.get(owner);
  if (!prior) return;
  elapsed.delete(owner);
  // A new message supersedes the last token. Rebind the in-flight calculation
  // synchronously before it can resume from its next yield.
  prior.current = () => false;
  if (
    request.kind !== 'advance' ||
    !current() ||
    !idleAdvance(request) ||
    request.requestedHorizonMicroseconds !== prior.expected.requestedHorizonMicroseconds ||
    !sameCheckpoint(request, prior.expected)
  )
    return;
  prior.current = current;
  return prior.reply.then((response): WorkerReply | Promise<WorkerReply> => {
    if (!current()) return null;
    if (
      !response?.ok ||
      response.kind !== 'advance' ||
      response.advance.executionStatus !== 'ready' ||
      response.advance.committedHorizonMicroseconds !== request.requestedHorizonMicroseconds ||
      !response.advance.result?.solved ||
      !response.advance.result.quality?.passed
    )
      return evaluateBatches(
        request,
        current,
        yieldWorkerTask,
        owner,
        openDedicatedElectronicsAdvanceSession,
      );
    return {
      ...response,
      requestId: request.requestId,
      metrics: { ...response.metrics, pipelineHit: true },
    };
  });
}

// The Worker owns a bounded run of the session clock. The host grants elapsed
// time once. The second observation starts at the exact checkpoint produced
// by the first, without a second trip through the main thread.
async function runClockWindow(
  request: SimulationAdvanceRequest,
  first: Promise<ElectronicsSimulationWorkerResponse | null>,
  isCurrent: () => boolean,
  owner?: ElectricalTemplateOwner,
): Promise<ElectronicsSimulationWorkerResponse | null> {
  const response = await first;
  if (!isCurrent()) return null;
  if (!response?.ok || response.kind !== 'advance') return response;
  const from = request.state.continuation?.committedHorizonMicroseconds;
  const mid = request.requestedHorizonMicroseconds;
  const end = request.clockThroughMicroseconds;
  const scan = !!response.advance.ledTemporal?.sevenSegments?.length;

  if (
    from === undefined ||
    from <= 0 ||
    !Number.isSafeInteger(from) ||
    request.state.continuation?.clockProfileId !== 'electrothermal-v1' ||
    end === undefined ||
    !Number.isSafeInteger(end) ||
    mid - from !== 25_000 ||
    end <= mid ||
    end - mid > 25_000 ||
    request.preparedRequestId !== undefined ||
    (request.prepareThroughMicroseconds !== undefined &&
      (!response.metrics.pipelineHit || !rollingDrive(request))) ||
    (!scan &&
      !request.document.components.some((c) => c.componentTypeId === 'l298n-motor-driver')) ||
    request.inputEvents?.some((event) => event.operation !== 'wiperPosition') ||
    !completeClockObservation(response.advance, from, mid, scan)
  )
    return response;
  const following = await evaluateBatches(
    {
      kind: 'advance',
      protocolVersion: request.protocolVersion,
      engineRevision: request.engineRevision,
      requestId: request.requestId,
      projectSessionId: request.projectSessionId,
      generationId: request.generationId,
      document: request.document,
      state: response.advance.state,
      requestedHorizonMicroseconds: end,
    },
    isCurrent,
    yieldWorkerTask,
    owner,
    openDedicatedElectronicsAdvanceSession,
  );
  if (!isCurrent()) return null;
  // A partial second observation has no authority. The ordinary path will
  // resume at mid, including its normal fault/yield and cancellation handling.
  if (
    !following?.ok ||
    following.kind !== 'advance' ||
    !completeClockObservation(following.advance, mid, end, scan)
  )
    return response;
  return {
    ...response,
    advance: { ...response.advance, following: following.advance },
    metrics: {
      ...response.metrics,
      computeMs: response.metrics.computeMs + following.metrics.computeMs,
    },
  };
}

// A warm drive poll can claim a previous private step, solve one step
// for delivery and overlap one more private step with message transport.
function rollingDrive(request: SimulationAdvanceRequest) {
  const next = request.requestedHorizonMicroseconds + 25_000;
  return (
    idleAdvance(request) &&
    request.clockThroughMicroseconds === next &&
    request.prepareThroughMicroseconds === next + 25_000 &&
    Number.isSafeInteger(next + 25_000) &&
    request.document.components.some((c) => c.componentTypeId === 'l298n-motor-driver')
  );
}

function continueWorker(
  request: EvaluationRequest,
  isCurrent: () => boolean,
  owner?: ElectricalTemplateOwner,
  prepared?: PreparedWorkerAdvance,
) {
  const reply =
    (owner && takeElapsedObservation(request, isCurrent, owner)) ??
    evaluateBatches(
      request,
      isCurrent,
      yieldWorkerTask,
      owner,
      openDedicatedElectronicsAdvanceSession,
      prepared,
    );
  if (request.kind === 'advance' && request.clockThroughMicroseconds !== undefined) {
    const delivered = runClockWindow(request, reply, isCurrent, owner);
    if (owner && rollingDrive(request)) {
      void delivered.then((response) => {
        if (!response?.ok || response.kind !== 'advance') return;
        queueMicrotask(() => {
          try {
            if (!isCurrent()) return;
            const first = response.advance;
            const last = first.following ?? first;
            const through = last.committedHorizonMicroseconds + 25_000;
            if (
              through > request.prepareThroughMicroseconds! ||
              !last.result?.quality?.passed ||
              last.executionStatus !== 'ready'
            )
              return;
            prepareElapsedObservation(
              {
                ...request,
                state: first.following ? first.state : request.state,
                requestedHorizonMicroseconds: last.requestedHorizonMicroseconds,
                prepareThroughMicroseconds: through,
              },
              last,
              owner,
              isCurrent,
            );
          } catch {
            // The next ordinary request can always resume without a hint.
          }
        });
      });
    }
    return delivered;
  }
  if (owner && request.kind === 'advance' && !request.inputEvents?.length) {
    // Reply delivery and the next import are independent of React/RAF.
    // The usual import stops before any instruction. A second elapsed
    // interval is computed privately only on an explicit paired poll.
    void reply.then((response) => {
      if (!response?.ok || response.kind !== 'advance') return;
      queueMicrotask(() => {
        try {
          if (!isCurrent()) return;
          if (
            response.advance.state.continuation?.clockProfileId === 'electrothermal-v1' &&
            !response.advance.ledTemporal?.sevenSegments?.length &&
            !(
              request.document.components.some((c) => c.componentTypeId === 'arduino-uno') &&
              request.document.components.some((c) => c.componentTypeId === 'l298n-motor-driver')
            )
          )
            return;
          const horizon = nextPreparation(response.advance);
          if (horizon === undefined) return;
          if (prepareElapsedObservation(request, response.advance, owner, isCurrent)) return;
          const warm = prepareWake(
            {
              ...request,
              kind: 'prepare-advance',
              state: response.advance.state,
              requestedHorizonMicroseconds: horizon,
            },
            owner,
          );
          if (warm) initialWake.set(owner, { ...warm, current: isCurrent });
        } catch {
          // A failed hint leaves the normal prepare and advance paths intact.
        }
      });
    });
  }
  return reply;
}

async function evaluateBatches(
  request: EvaluationRequest,
  isCurrent: () => boolean,
  yieldControl: () => Promise<void>,
  electricalTemplateOwner?: ElectricalTemplateOwner,
  openDedicatedSession?: typeof openDedicatedElectronicsAdvanceSession,
  prepared?: PreparedWorkerAdvance,
): Promise<ElectronicsSimulationWorkerResponse | null> {
  if (
    request.kind !== 'advance' ||
    request.protocolVersion !== ELECTRONICS_SIMULATION_WORKER_PROTOCOL ||
    request.engineRevision !== ELECTRONICS_SIMULATION_ENGINE_REVISION ||
    !Number.isSafeInteger(request.requestedHorizonMicroseconds) ||
    request.requestedHorizonMicroseconds < 0
  )
    return isCurrent() ? evaluateSimulationWorkerRequest(request) : null;
  let session: ReturnType<typeof createElectronicsAdvanceSession> | undefined = prepared?.session;
  try {
    const prepareStarted = globalThis.performance.now();
    // A dedicated session takes its own deep snapshot synchronously. Keep
    // the envelope by value and avoid cloning the graph a second time.
    const owned = { ...request };
    const advance = {
      requestedHorizonMicroseconds: owned.requestedHorizonMicroseconds,
      state: owned.state,
      ...(owned.inputEvents ? { inputEvents: owned.inputEvents } : {}),
    };
    const observations = {
      observeLedTemporal: true,
      observeSevenSegmentTemporal: true,
      ...(electricalTemplateOwner ? { electricalTemplateOwner } : {}),
    };
    const dedicated =
      prepared?.session ?? openDedicatedSession?.(owned.document, advance, observations);
    if (!dedicated) owned.document = structuredClone(owned.document);
    session = dedicated ?? createElectronicsAdvanceSession(owned.document, advance, observations);
    let computeMs = (prepared?.computeMs ?? 0) + globalThis.performance.now() - prepareStarted;
    let sliceStarted = globalThis.performance.now();
    let continuedInTurn = false;
    while (isCurrent()) {
      const before = globalThis.performance.now();
      const batch =
        dedicated && continuedInTurn ? dedicated.stepThroughOwnedPauses(sliceStarted + 8) : null;
      const timed = batch ? batch.timed : session.step();
      const now = globalThis.performance.now();
      computeMs += now - before;
      if (!isCurrent()) return null;
      if (timed)
        return timedResponse(
          owned,
          timed,
          computeMs,
          prepared?.computeMs,
          timed.executionStatus === 'ready' ? dedicated?.presentationLayout() : undefined,
        );
      if (batch?.sliceExhausted || now - sliceStarted >= 8) {
        await yieldControl();
        sliceStarted = globalThis.performance.now();
        continuedInTurn = false;
      } else continuedInTurn = true;
    }
    return null;
  } catch (error) {
    return isCurrent()
      ? failure(
          request,
          'internal',
          error instanceof Error ? error.message : 'Electronics execution failed.',
        )
      : null;
  } finally {
    session?.dispose();
  }
}
