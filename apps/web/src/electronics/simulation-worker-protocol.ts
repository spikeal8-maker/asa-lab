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
  readonly preparedRequestId?: string;
  /** A bounded second interval already covered by this host poll. Never a publication grant. */
  readonly prepareThroughMicroseconds?: number;
  /** A second elapsed observation granted by the live host, in this same delivery. */
  readonly clockThroughMicroseconds?: number;
  readonly kind: 'advance';
  readonly document: SchematicDocument;
  readonly state: ElectronicsTimedState;
  readonly requestedHorizonMicroseconds: number;
  readonly inputEvents?: readonly ElectronicsTimedInputEvent[];
}

export interface SimulationPrepareRequest extends Omit<
  SimulationAdvanceRequest,
  | 'kind'
  | 'preparedRequestId'
  | 'inputEvents'
  | 'prepareThroughMicroseconds'
  | 'clockThroughMicroseconds'
> {
  readonly kind: 'prepare-advance';
}

export interface SimulationDiscardPreparation extends SimulationWorkerRequestBase {
  readonly kind: 'discard-preparation';
  readonly preparedRequestId: string;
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
