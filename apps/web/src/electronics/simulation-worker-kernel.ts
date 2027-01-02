import type {
  ElectronicsSimulationWorkerResponse,
  SimulationAdvanceRequest,
  SimulationDiscardPreparation,
  SimulationPreflightRequest,
  SimulationPrepareRequest,
} from './simulation-worker-protocol';

export type KernelReply = Promise<ElectronicsSimulationWorkerResponse | null>;
export type IsActive = () => boolean;

export interface PreparedStep {
  dispose(): void;
  matchesDiscard(notice: SimulationDiscardPreparation): boolean;
  evaluate(request: SimulationAdvanceRequest, active: IsActive): KernelReply | null;
}

/**
 * The Worker transport owns ordering, clocks, cancellation and delivery. A kernel
 * owns the physics and its optional private caches. No canvas or host timers
 * cross the boundary. A replacement must speak the same versioned wire format.
 */
export interface SimulationKernel<Cache> {
  open(): Cache;
  close(cache: Cache): void;
  inspect(
    request: SimulationPreflightRequest | SimulationAdvanceRequest,
  ): ElectronicsSimulationWorkerResponse;
  advance(request: SimulationAdvanceRequest, active: IsActive, cache?: Cache): KernelReply;
  prepare?(request: SimulationPrepareRequest, cache: Cache): PreparedStep | null;
  discard?(cache: Cache, preparedRequestId?: string): void;
  /** Move a pending private observation without sharing mutable cache state. */
  handoff?(source: Cache, destination: Cache): void;
  /** Only a kernel with exact checkpoint comparison can reuse private time. */
  sameState?(a: SimulationAdvanceRequest['state'], b: SimulationAdvanceRequest['state']): boolean;
}
