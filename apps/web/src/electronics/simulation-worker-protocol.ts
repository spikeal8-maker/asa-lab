import type {
  ElectronicsArduinoSerialProjection,
  ElectronicsLedTemporalObservation,
  ElectronicsTimedDiagnostic,
  ElectronicsTimedInputEvent,
  ElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import type { SchematicDocument, SolveResult } from '../api';

export const ELECTRONICS_SIMULATION_WORKER_PROTOCOL = 2 as const;
export const ELECTRONICS_SIMULATION_ENGINE_REVISION = 'asa-electronics-solver-v21' as const;

interface SimulationWorkerRequestBase {
  readonly protocolVersion: typeof ELECTRONICS_SIMULATION_WORKER_PROTOCOL;
  readonly engineRevision: typeof ELECTRONICS_SIMULATION_ENGINE_REVISION;
  readonly requestId: string;
  readonly generationId: number;
  readonly projectSessionId: string;
}

export interface SimulationPreflightRequest extends SimulationWorkerRequestBase {
  readonly kind: 'preflight';
  readonly document: SchematicDocument;
}

export interface SimulationAdvanceRequest extends SimulationWorkerRequestBase {
  /** Live 1× only. A Worker may retain elapsed observations, never publish ahead. */
  readonly liveClock?: true;
  readonly preparedRequestId?: string;
  /** Elapsed private work beyond this delivery. Never a publication grant. */
  readonly prepareThroughMicroseconds?: number;
  /** A second elapsed observation granted by the live host, in this same delivery. */
  readonly clockThroughMicroseconds?: number;
  /** Only the immutable editor transport may request early replies. */
  readonly streamThroughMicroseconds?: number;
  readonly kind: 'advance';
  readonly document: SchematicDocument;
  readonly state: ElectronicsTimedState;
  readonly requestedHorizonMicroseconds: number;
  readonly inputEvents?: readonly ElectronicsTimedInputEvent[];
}

export interface SimulationPrepareRequest extends Omit<
  SimulationAdvanceRequest,
  | 'kind'
  | 'liveClock'
  | 'preparedRequestId'
  | 'inputEvents'
  | 'prepareThroughMicroseconds'
  | 'clockThroughMicroseconds'
  | 'streamThroughMicroseconds'
> {
  readonly kind: 'prepare-advance';
}

export interface SimulationDiscardPreparation extends SimulationWorkerRequestBase {
  readonly kind: 'discard-preparation';
  readonly preparedRequestId: string;
  /** Re-evaluate only this private pair under requestId with a queued wiper sample. */
  readonly replacementInput?: ElectronicsTimedInputEvent;
}

export interface SimulationCancelRequest extends SimulationWorkerRequestBase {
  readonly kind: 'cancel-generation';
}

export type ElectronicsSimulationWorkerRequest =
  SimulationPreflightRequest | SimulationAdvanceRequest | SimulationCancelRequest;

/** The dedicated transport also accepts private, non-publishing preparation messages. */
export type ElectronicsSimulationWorkerMessage =
  ElectronicsSimulationWorkerRequest | SimulationPrepareRequest | SimulationDiscardPreparation;

export interface SimulationTimedAdvancePayload {
  readonly executionStatus: 'ready' | 'yielded' | 'fault';
  readonly requestedHorizonMicroseconds: number;
  readonly committedHorizonMicroseconds: number;
  readonly state: ElectronicsTimedState;
  readonly result: SolveResult | null;
  readonly ledTemporal?: ElectronicsLedTemporalObservation;
  readonly serial: readonly ElectronicsArduinoSerialProjection[];
  readonly diagnostics: readonly ElectronicsTimedDiagnostic[];
}

/** Reject gaps, partial checkpoints and nested runs on either side of the Worker boundary. */
export function completeClockObservation(
  step: SimulationTimedAdvancePayload,
  start: number | undefined,
  stop: number,
  scan: boolean,
): boolean {
  return (
    start !== undefined &&
    !('following' in step) &&
    step.executionStatus === 'ready' &&
    step.requestedHorizonMicroseconds === stop &&
    step.committedHorizonMicroseconds === stop &&
    step.result?.solved === true &&
    step.result.quality?.passed === true &&
    step.state.continuation?.clockProfileId === 'electrothermal-v1' &&
    step.state.continuation.committedHorizonMicroseconds === stop &&
    (!scan || !!step.ledTemporal?.sevenSegments?.length) &&
    (!step.ledTemporal ||
      (step.ledTemporal.fromMicroseconds === start && step.ledTemporal.toMicroseconds === stop))
  );
}

/** The two observations remain separate. No input event or Serial byte is replayed. */
export interface SimulationClockDelivery extends SimulationTimedAdvancePayload {
  /** Live client only. Reuse the zero checkpoint instead of sending it twice. */
  readonly initialPreparationId?: string;
  readonly following?: SimulationTimedAdvancePayload;
}

export interface SimulationWorkerMetrics {
  /** Portion of the reported compute time performed before the authoritative request. */
  readonly preparedComputeMs?: number;
  /** The ordinary request claimed the preceding poll's exact elapsed interval. */
  readonly pipelineHit?: true;
  readonly computeMs: number;
  readonly solverRevision: typeof ELECTRONICS_SIMULATION_ENGINE_REVISION;
  readonly executionStatus: 'preflight' | 'ready' | 'yielded' | 'fault';
  readonly requestedHorizonMicroseconds?: number;
  readonly committedHorizonMicroseconds?: number;
  readonly simulationInputDigest?: string;
  readonly topologySignature?: string;
}

interface SimulationWorkerResponseBase {
  readonly protocolVersion: typeof ELECTRONICS_SIMULATION_WORKER_PROTOCOL;
  readonly requestId: string;
  readonly generationId: number;
  readonly projectSessionId: string;
}

export type SimulationWorkerSuccessResponse =
  | (SimulationWorkerResponseBase & {
      readonly ok: true;
      readonly kind: 'preflight';
      readonly result: SolveResult;
      readonly metrics: SimulationWorkerMetrics;
    })
  | (SimulationWorkerResponseBase & {
      readonly ok: true;
      readonly kind: 'advance';
      readonly advance: SimulationClockDelivery;
      readonly nextWindow?: true;
      readonly metrics: SimulationWorkerMetrics;
    });

export type ElectronicsSimulationWorkerResponse =
  | SimulationWorkerSuccessResponse
  | (SimulationWorkerResponseBase & {
      readonly ok: false;
      readonly code:
        'protocol-mismatch' | 'solver-mismatch' | 'cancelled' | 'invalid-request' | 'internal';
      readonly message: string;
    });

type Reference = Omit<SimulationAdvanceRequest, 'document'> & {
  readonly documentRequestId: string;
};

export interface SimulationSuspendClock extends SimulationWorkerRequestBase {
  readonly kind: 'suspend-clock';
}

export type DocumentMessage = ElectronicsSimulationWorkerMessage | Reference;

type Transfer = Pick<
  SimulationAdvanceRequest,
  | 'requestId'
  | 'generationId'
  | 'projectSessionId'
  | 'engineRevision'
  | 'protocolVersion'
  | 'document'
>;

function snapshot({
  requestId,
  generationId,
  projectSessionId,
  engineRevision,
  protocolVersion,
  document,
}: SimulationAdvanceRequest): Transfer {
  return { requestId, generationId, projectSessionId, engineRevision, protocolVersion, document };
}

function matches(
  previous: Transfer | undefined,
  request: SimulationAdvanceRequest | Reference,
): previous is Transfer {
  return (
    !!previous &&
    previous.generationId === request.generationId &&
    previous.projectSessionId === request.projectSessionId &&
    previous.engineRevision === request.engineRevision &&
    previous.protocolVersion === request.protocolVersion
  );
}

// Only the live controller owns an immutable canonical document. Inputs and
// checkpoints have separate lifetimes and always travel with the current tick.
// The dedicated Worker receives posts in order, even while the solver yields.
export function liveDocumentSender(
  post: (message: ElectronicsSimulationWorkerRequest | Reference) => void,
) {
  let previous: Transfer | undefined;
  return (request: ElectronicsSimulationWorkerRequest) => {
    if (request.kind !== 'advance') {
      previous = undefined;
      post(request);
      return;
    }
    const { document, ...tick } = request;
    if (matches(previous, request) && document === previous.document) {
      post({ ...tick, documentRequestId: previous.requestId });
      return;
    }
    post(request);
    // Limit this contract to multiplexed displays and motor drives. Other
    // sessions (including individual LED pulses) keep self-contained posts.
    previous = document.components.some(
      (part) => part.kind === 'seven-segment' || part.componentTypeId === 'l298n-motor-driver',
    )
      ? snapshot(request)
      : undefined;
  };
}

// A single slot per dedicated channel. Preflight and cancellation invalidate it.
// A failed lookup must never be treated as permission to use another circuit.
export function liveDocumentReceiver() {
  let previous: Transfer | undefined;
  return (message: DocumentMessage): ElectronicsSimulationWorkerMessage => {
    if (message.kind !== 'advance') {
      if (message.kind === 'preflight' || message.kind === 'cancel-generation')
        previous = undefined;
      return message;
    }
    if (!('documentRequestId' in message)) {
      previous = snapshot(message);
      return message;
    }
    const { documentRequestId, ...tick } = message;
    if (
      'document' in message ||
      !matches(previous, message) ||
      !previous.document ||
      !previous.requestId ||
      previous.requestId !== documentRequestId
    ) {
      previous = undefined;
      throw new Error('Missing or stale circuit reference.');
    }
    return { ...tick, document: previous.document };
  };
}

// A slow editor can grant up to two more elapsed pairs. Do not combine this
// with an imported wake or with the single-step preparation protocol.
export function elapsedPairs(request: SimulationAdvanceRequest): number {
  const end = request.clockThroughMicroseconds;
  const limit = request.streamThroughMicroseconds;
  if (
    end === undefined ||
    limit === undefined ||
    !Number.isSafeInteger(limit) ||
    end !== request.requestedHorizonMicroseconds + 25_000 ||
    request.preparedRequestId !== undefined ||
    request.prepareThroughMicroseconds !== undefined ||
    request.state?.continuation?.clockProfileId !== 'electrothermal-v1' ||
    request.state.continuation.committedHorizonMicroseconds !== end - 50_000 ||
    (request.inputEvents !== undefined &&
      (!Array.isArray(request.inputEvents) ||
        request.inputEvents.some((event) => event?.operation !== 'wiperPosition')))
  )
    return 0;
  return limit === end + 50_000 ? 1 : limit === end + 100_000 ? 2 : 0;
}

// A single pair can end between two 25 ms ticks. It has no spare grant,
// but its exact terminal checkpoint can serve an input after a later poll.
export function revisableEnd(request: SimulationAdvanceRequest, pairs: number) {
  if (pairs) return request.streamThroughMicroseconds;
  const end = request.clockThroughMicroseconds;
  const mid = request.requestedHorizonMicroseconds;
  return end !== undefined &&
    Number.isSafeInteger(end) &&
    end > mid &&
    end <= mid + 25_000 &&
    request.streamThroughMicroseconds === undefined &&
    request.preparedRequestId === undefined &&
    request.prepareThroughMicroseconds === undefined &&
    request.state?.continuation?.clockProfileId === 'electrothermal-v1' &&
    request.state.continuation.committedHorizonMicroseconds === mid - 25_000
    ? end
    : undefined;
}

export function nextWindowId(id: string) {
  return id + '/next';
}
