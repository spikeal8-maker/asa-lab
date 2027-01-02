import type {
  ElectronicsTimedInputEvent,
  ElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import type { SchematicDocument, SolveResult } from '../api';
import { SimulationWorkerError, type SimulationWorkerErrorCode } from './simulation-failure';
import {
  ELECTRONICS_SIMULATION_ENGINE_REVISION,
  ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
  completeClockObservation,
  liveDocumentSender,
  elapsedPairs,
  revisableEnd,
  nextWindowId,
  type ElectronicsSimulationWorkerRequest,
  type SimulationPrepareRequest,
  type SimulationSuspendClock,
  type SimulationDiscardPreparation,
  type ElectronicsSimulationWorkerResponse,
  type SimulationAdvanceRequest,
  type SimulationPreflightRequest,
  type SimulationClockDelivery,
  type SimulationWorkerSuccessResponse,
} from './simulation-worker-protocol';

export interface ElectronicsSimulationWorkerLike {
  onmessage: ((event: MessageEvent<ElectronicsSimulationWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: ElectronicsSimulationWorkerRequest): void;
  postPreparation?(message: SimulationPrepareRequest | SimulationDiscardPreparation): void;
  suspendClock?(message: SimulationSuspendClock): void;
  terminate(): void;
}

export type ElectronicsSimulationWorkerFactory = () => ElectronicsSimulationWorkerLike;

interface PendingSimulation {
  readonly generationId: number;
  readonly projectSessionId: string;
  readonly resolve: (value: SimulationWorkerSuccessResponse) => void;
  readonly reject: (reason: Error) => void;
  readonly timeout: ReturnType<typeof setTimeout>;
}

function defaultWorkerFactory(live = false): ElectronicsSimulationWorkerLike {
  const worker = new Worker(new URL('./simulation.worker.ts', import.meta.url), {
    type: 'module',
    name: 'asa-electronics-simulation',
  });
  const post = worker.postMessage.bind(worker);
  return Object.assign(worker, {
    ...(live ? { postMessage: liveDocumentSender(post), suspendClock: post } : {}),
    postPreparation: (message: SimulationPrepareRequest | SimulationDiscardPreparation) =>
      post(message),
  });
}

type EvaluationRequest = SimulationPreflightRequest | SimulationAdvanceRequest;

export class ElectronicsSimulationWorkerClient {
  // The live editor owns immutable documents and advances in order. Other
  // clients can mutate requests, so they always send self-contained work.
  private streamEnabled = false;
  private stream?:
    | {
        document: SchematicDocument;
        generationId: number;
        pending: Map<string, ElectronicsSimulationWorkerResponse | null>;
        tail: { id: string; through: number };
        revision?: { id: string; source: string; input: ElectronicsTimedInputEvent };
        next?: { id: string; state: ElectronicsTimedState; scan: boolean; from: number };
      }
    | undefined;
  private worker: ElectronicsSimulationWorkerLike | null = null;
  private generationId = 0;
  private requestSequence = 0;
  private projectSessionId: string | null = null;
  private workerFailure: SimulationWorkerError | null = null;
  private readonly pending = new Map<string, PendingSimulation>();

  constructor(
    private readonly workerFactory: ElectronicsSimulationWorkerFactory = defaultWorkerFactory,
    private readonly requestTimeoutMs = 30_000,
  ) {}

  static forLiveController() {
    const client = new ElectronicsSimulationWorkerClient(() => defaultWorkerFactory(true));
    client.streamEnabled = true;
    return client;
  }

  beginGeneration(projectSessionId: string): number {
    this.stopActiveGeneration('Electronics simulation was superseded by a newer document.');
    this.projectSessionId = projectSessionId;
    this.workerFailure = null;
    try {
      const worker = this.workerFactory();
      this.worker = worker;
      worker.onmessage = (event) => {
        if (this.worker !== worker) return;
        try {
          this.handleMessage(event.data);
        } catch (error) {
          this.failWorker(
            worker,
            'invalid-response',
            error instanceof Error ? error.message : 'Invalid Electronics Worker response.',
          );
        }
      };
      worker.onerror = (event) => {
        this.failWorker(worker, 'worker-runtime', event.message || 'Electronics Worker failed.');
      };
      worker.onmessageerror = () => {
        this.failWorker(
          worker,
          'worker-message',
          'Electronics Worker response could not be decoded.',
        );
      };
    } catch (error) {
      this.workerFailure = new SimulationWorkerError(
        'worker-start',
        error instanceof Error ? error.message : 'Electronics Worker could not start.',
      );
    }
    return this.generationId;
  }

  preflight(generationId: number, document: SchematicDocument): Promise<SolveResult> {
    this.stream = undefined;
    try {
      return this.send({
        ...this.requestBase(generationId),
        kind: 'preflight',
        document,
      }).then((response) => {
        if (response.kind !== 'preflight') {
          throw new SimulationWorkerError(
            'invalid-response',
            'Electronics Worker returned the wrong response kind.',
          );
        }
        return response.result;
      });
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error('Electronics request failed.'),
      );
    }
  }

  /** Preparation has no public result. A matching ordinary advance is still required. */
  prepareAdvance(
    generationId: number,
    document: SchematicDocument,
    state: ElectronicsTimedState,
    horizon: number,
  ): string | null {
    this.stream = undefined;
    const worker = this.worker;
    if (!worker?.postPreparation || !this.isCurrent(generationId)) return null;
    try {
      const base = this.requestBase(generationId);
      worker.postPreparation({
        ...base,
        kind: 'prepare-advance',
        document,
        state,
        requestedHorizonMicroseconds: horizon,
      });
      return base.requestId;
    } catch {
      // A failed optional clone leaves the normal advance and its error handling intact.
      return null;
    }
  }

  reviseUnclaimedWindows(
    generationId: number,
    event?: ElectronicsTimedInputEvent,
    elapsed = 0,
  ): void {
    const stream = this.stream;
    if (!stream || stream.generationId !== generationId || stream.revision) return;
    // Claims remove their own slot before waiting for a reply.
    const queued = stream.pending.keys().next().value;
    if (!this.worker?.postPreparation) return;
    if (event?.operation !== 'wiperPosition' || typeof event.payload !== 'number') {
      this.stream = undefined;
      if (queued) this.discardPreparedAdvance(generationId, queued);
      return;
    }
    // A turn can reach the last claimed pair before its reply reaches
    // the UI. Only new host time can fund work beyond the original grant.
    if (!queued && (!Number.isSafeInteger(elapsed) || elapsed < stream.tail.through)) return;
    const id = queued ?? stream.tail.id;
    try {
      const base = this.requestBase(generationId);
      stream.revision = { id: base.requestId, source: id, input: { ...event } };
      stream.pending.set(base.requestId, null);
      this.worker.postPreparation({
        ...base,
        kind: 'discard-preparation',
        preparedRequestId: id,
        replacementInput: event,
      });
    } catch {
      this.stream = undefined;
    }
  }

  discardPreparedAdvance(generationId: number, preparedRequestId: string): void {
    if (!this.worker?.postPreparation || !this.isCurrent(generationId)) return;
    try {
      this.worker.postPreparation({
        ...this.requestBase(generationId),
        kind: 'discard-preparation',
        preparedRequestId,
      });
    } catch {
      // The caller has already dropped the only grant that could consume it.
    }
  }

  suspendClock(generationId: number): void {
    if (!this.worker?.suspendClock || !this.isCurrent(generationId)) return;
    try {
      this.worker.suspendClock({ ...this.requestBase(generationId), kind: 'suspend-clock' });
    } catch {
      // Unclaimed checkpoints are private and cannot advance the paused clock.
    }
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
    liveClock = false,
  ): Promise<SimulationClockDelivery> {
    try {
      const base = this.requestBase(generationId);
      const stream = this.stream;
      const next = stream?.next;
      const revision = stream?.revision;
      const event = inputEvents[0];
      // The controller may have retimed the queued sample, or admitted
      // additional input. A revision may never stand in for either case.
      const matching =
        revision &&
        event &&
        inputEvents.length === 1 &&
        next &&
        event.operation === revision.input.operation &&
        event.targetId === revision.input.targetId &&
        Object.is(event.payload, revision.input.payload) &&
        event.atMicroseconds === Math.max(revision.input.atMicroseconds, next.from + 1);
      const claim =
        stream &&
        next &&
        stream.generationId === generationId &&
        next.state === state &&
        stream.document === document &&
        (revision ? matching : !inputEvents.length) &&
        preparedRequestId === undefined &&
        requestedHorizonMicroseconds === next.from + 25_000 &&
        clockThroughMicroseconds === next.from + 50_000
          ? (revision?.id ?? next.id)
          : undefined;
      // A new wiper sample invalidates a prepared scan. Keep the granted
      // pair intact but bound the unclaimed work during a drag to one pair.
      const limit =
        !claim &&
        this.streamEnabled &&
        clockThroughMicroseconds !== undefined &&
        (prepareThroughMicroseconds === clockThroughMicroseconds + 50_000 ||
          prepareThroughMicroseconds === clockThroughMicroseconds + 100_000)
          ? inputEvents.length
            ? clockThroughMicroseconds + 50_000
            : prepareThroughMicroseconds
          : undefined;
      const request: SimulationAdvanceRequest = {
        ...base,
        requestId: claim ?? base.requestId,
        ...(liveClock && this.streamEnabled ? { liveClock: true as const } : {}),
        kind: 'advance',
        ...(preparedRequestId === undefined ? {} : { preparedRequestId }),
        ...(limit !== undefined
          ? { streamThroughMicroseconds: limit }
          : prepareThroughMicroseconds === undefined
            ? {}
            : { prepareThroughMicroseconds }),
        ...(clockThroughMicroseconds === undefined ? {} : { clockThroughMicroseconds }),
        document,
        state,
        requestedHorizonMicroseconds,
        ...(inputEvents.length > 0 ? { inputEvents } : {}),
      };
      if (!claim) {
        this.stream = undefined;
        let left = elapsedPairs(request);
        const end = this.streamEnabled ? revisableEnd(request, left) : undefined;
        if (end !== undefined) {
          const pending = new Map<string, ElectronicsSimulationWorkerResponse | null>();
          let id = request.requestId;
          while (left-- > 0) {
            id = nextWindowId(id);
            pending.set(id, null);
          }
          this.stream = {
            document,
            generationId,
            pending,
            tail: { id: nextWindowId(id), through: end + 50_000 },
          };
        }
      }
      const active = this.stream;
      const buffered = claim && active ? active.pending.get(claim) : undefined;
      if (claim && active) {
        delete active.next;
        active.pending.delete(claim);
        if (revision) this.stream = undefined;
      }
      return this.send(request, claim !== undefined, buffered).then((response) => {
        if (response.kind !== 'advance') {
          throw new SimulationWorkerError(
            'invalid-response',
            'Electronics Worker returned the wrong response kind.',
          );
        }
        if (
          claim &&
          next &&
          response.advance.following === undefined &&
          response.advance.executionStatus === 'ready' &&
          !completeClockObservation(
            response.advance,
            next.from,
            requestedHorizonMicroseconds,
            next.scan,
          )
        ) {
          throw new SimulationWorkerError(
            'invalid-response',
            'Unexpected prepared clock interval.',
          );
        }
        if (response.advance.following !== undefined) {
          const { following, ...first } = response.advance;
          const scan = claim && next ? next.scan : !!first.ledTemporal?.sevenSegments?.length;
          if (
            clockThroughMicroseconds === undefined ||
            !Number.isSafeInteger(clockThroughMicroseconds) ||
            clockThroughMicroseconds <= requestedHorizonMicroseconds ||
            clockThroughMicroseconds - requestedHorizonMicroseconds > 25_000 ||
            !completeClockObservation(
              first,
              state.continuation?.committedHorizonMicroseconds,
              requestedHorizonMicroseconds,
              scan,
            ) ||
            !completeClockObservation(
              following,
              requestedHorizonMicroseconds,
              clockThroughMicroseconds,
              scan,
            )
          )
            throw new SimulationWorkerError(
              'invalid-response',
              'Unexpected simulation clock interval.',
            );
        }
        if (active && this.stream === active) {
          const id = nextWindowId(request.requestId);
          if (
            response.advance.following &&
            ((response.nextWindow && active.pending.has(id)) ||
              (active.tail.id === id && active.revision?.source === id))
          ) {
            // A checkpoint consists of two readonly records with scalar fields.
            // Its identity is a valid key only while both stay immutable.
            Object.freeze(response.advance.following.state.continuation);
            Object.freeze(response.advance.following.state);
            active.next = {
              id,
              scan: !!response.advance.following.ledTemporal?.sevenSegments?.length,
              state: response.advance.following.state,
              from: response.advance.following.committedHorizonMicroseconds,
            };
          } else this.stream = undefined;
        }
        if (
          this.streamEnabled &&
          requestedHorizonMicroseconds === 0 &&
          response.advance.executionStatus === 'ready' &&
          response.advance.committedHorizonMicroseconds === 0 &&
          response.advance.state.continuation?.clockProfileId === 'electrothermal-events-v2' &&
          response.advance.ledTemporal?.components.length
        )
          return { ...response.advance, initialPreparationId: response.requestId };
        return response.advance;
      });
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error('Electronics request failed.'),
      );
    }
  }

  isCurrent(generationId: number, projectSessionId?: string): boolean {
    return (
      generationId === this.generationId &&
      (projectSessionId === undefined || projectSessionId === this.projectSessionId)
    );
  }

  cancelActiveGeneration(): void {
    this.stopActiveGeneration('Electronics simulation was cancelled.');
  }

  dispose(): void {
    this.stopActiveGeneration('Electronics Worker was disposed.');
  }

  private requestBase(generationId: number): {
    protocolVersion: typeof ELECTRONICS_SIMULATION_WORKER_PROTOCOL;
    engineRevision: typeof ELECTRONICS_SIMULATION_ENGINE_REVISION;
    requestId: string;
    generationId: number;
    projectSessionId: string;
  } {
    if (generationId !== this.generationId || !this.projectSessionId) {
      throw new SimulationWorkerError(
        'cancelled',
        'Electronics simulation generation is no longer active.',
      );
    }
    return {
      protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
      engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
      requestId: `electronics-${generationId}-${++this.requestSequence}`,
      generationId,
      projectSessionId: this.projectSessionId,
    };
  }

  private send(
    request: EvaluationRequest,
    claimed = false,
    buffered?: ElectronicsSimulationWorkerResponse | null,
  ): Promise<SimulationWorkerSuccessResponse> {
    if (!this.worker) {
      return Promise.reject(
        this.workerFailure ??
          new SimulationWorkerError(
            'cancelled',
            'Electronics simulation generation is no longer active.',
          ),
      );
    }
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.failWorker(
          worker,
          'worker-timeout',
          `Electronics Worker timed out after ${this.requestTimeoutMs} ms.`,
        );
      }, this.requestTimeoutMs);
      this.pending.set(request.requestId, {
        generationId: request.generationId,
        projectSessionId: request.projectSessionId,
        resolve,
        reject,
        timeout,
      });
      try {
        if (buffered) this.handleMessage(buffered);
        else if (!claimed) worker.postMessage(request);
      } catch (error) {
        this.failWorker(
          worker,
          'worker-post',
          error instanceof Error ? error.message : 'Electronics request could not be sent.',
        );
      }
    });
  }

  private stopActiveGeneration(message: string): void {
    const previousGeneration = this.generationId;
    const previousSession = this.projectSessionId;
    this.generationId += 1;
    this.rejectPending(message);
    if (this.worker) {
      const worker = this.worker;
      try {
        if (previousSession) {
          worker.postMessage({
            protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
            engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
            requestId: `cancel-${previousGeneration}-${++this.requestSequence}`,
            generationId: previousGeneration,
            projectSessionId: previousSession,
            kind: 'cancel-generation',
          });
        }
      } catch {
        // Best effort only. terminate() below is the actual interruption boundary.
      } finally {
        this.releaseWorker();
      }
    }
    this.projectSessionId = null;
  }

  private releaseWorker(): void {
    this.stream = undefined;
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
  }

  private failWorker(
    worker: ElectronicsSimulationWorkerLike,
    code: SimulationWorkerErrorCode,
    message: string,
  ): void {
    if (this.worker !== worker) return;
    this.workerFailure = new SimulationWorkerError(code, message);
    this.rejectPending(this.workerFailure);
    this.releaseWorker();
  }

  private handleMessage(response: ElectronicsSimulationWorkerResponse): void {
    const pending = this.pending.get(response.requestId);
    if (!pending) {
      if (this.stream?.pending.get(response.requestId) === null)
        this.stream.pending.set(response.requestId, response);
      return;
    }
    this.pending.delete(response.requestId);
    clearTimeout(pending.timeout);

    if (
      response.protocolVersion !== ELECTRONICS_SIMULATION_WORKER_PROTOCOL ||
      response.generationId !== pending.generationId ||
      response.projectSessionId !== pending.projectSessionId ||
      response.generationId !== this.generationId ||
      response.projectSessionId !== this.projectSessionId
    ) {
      pending.reject(
        new SimulationWorkerError(
          'stale-response',
          'Stale Electronics Worker response was discarded.',
        ),
      );
      return;
    }
    if (!response.ok) {
      pending.reject(
        new SimulationWorkerError(response.code, `${response.code}: ${response.message}`),
      );
      return;
    }
    pending.resolve(response);
  }

  private rejectPending(reason: string | SimulationWorkerError): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(
        typeof reason === 'string' ? new SimulationWorkerError('cancelled', reason) : reason,
      );
    }
    this.pending.clear();
  }
}
