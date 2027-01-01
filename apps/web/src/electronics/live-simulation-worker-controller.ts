import {
  sameCanonicalStructure,
  sameArduinoSources,
  withEditorArduinoSources,
  timedRuntimeEvents,
} from './live-simulation-inputs';
import { resetElectronicsTimedState } from '@asa-lab/electronics/timed-state';
import type {
  ElectronicsArduinoSerialProjection,
  ElectronicsLedTemporalObservation,
  ElectronicsTimedInputEvent,
  ElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import type { SchematicDocument, SolveResult } from '../api';
import {
  preflightFailure,
  SimulationFailure,
  timedAdvanceFailure,
  workerFailure,
} from './simulation-failure';
import { ElectronicsSimulationWorkerClient } from './simulation-worker-client';
import type { LiveHostClock } from './worker-clock';
import type { SimulationClockDelivery } from './simulation-worker-protocol';
import {
  acknowledgedArduinoWake,
  planArduinoWake,
  requestInitialArduinoTime,
  type ArduinoWake,
  type ArduinoWakeSnapshot,
} from './live-simulation-arduino-wake';
import { LivePointerTiming } from './live-pointer-timing';
import { LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS } from './led-temporal-presentation';

export interface ElectronicsSimulationWorkerExecutor {
  beginGeneration(projectSessionId: string): number;
  preflight(generationId: number, document: SchematicDocument): Promise<SolveResult>;
  advance(
    generationId: number,
    document: SchematicDocument,
    state: ElectronicsTimedState,
    requestedHorizonMicroseconds: number,
    inputEvents?: readonly ElectronicsTimedInputEvent[],
    preparedRequestId?: string,
    prepareThroughMicroseconds?: number,
    clockThroughMicroseconds?: number,
  ): Promise<SimulationClockDelivery>;
  prepareAdvance?(
    generationId: number,
    document: SchematicDocument,
    state: ElectronicsTimedState,
    horizon: number,
  ): string | null;
  discardPreparedAdvance?(generationId: number, preparedRequestId: string): void;
  cancelActiveGeneration(): void;
  dispose(): void;
}

export interface LiveSimulationInputBudget {
  readonly limit: number;
  readonly admitted: number;
  readonly accepted: number;
  readonly pending: number;
  readonly inFlight: number;
  readonly exhausted: boolean;
}

type DisplaySample = readonly [SolveResult, ElectronicsLedTemporalObservation];

export interface LiveSimulationWorkerCallbacks {
  readonly liveClock?: LiveHostClock;
  /** Opt in to shorter requests when an interactive host has a costly circuit.
   * The monotonic clock measures worker latency, never simulated time. */
  readonly observationClockMs?: () => number;
  /** Optional host ceiling; the canonical engine retains its own input limit. */
  readonly inputEventLimit?: number;
  readonly onInputBudget?: (budget: LiveSimulationInputBudget) => void;
  readonly onGenerationPending?: () => void;
  /** Allows mounting hidden native resources while the real time-zero request is in flight. */
  readonly onPreflightAssets?: (
    result: SolveResult,
    document: SchematicDocument,
  ) => void | Promise<void>;
  readonly onInitialReceipt?: () => void;
  readonly onInitialReady?: (hostHorizonOffsetMicroseconds: number) => void;
  /** Read current bounded host demand at dispatch; null pauses ordinary host work. */
  readonly readHostHorizonMicroseconds?: () => number | null;
  /** Elapsed time before display backpressure. May only authorize private work. */
  readonly readPreparationHorizonMicroseconds?: () => number | null;
  /** Defer idle polls only when the host has no active optical averaging to age out. */
  readonly allowIdlePollCoalescing?: () => boolean;
  /** Arm an asynchronous real host wake, or return null when this clock cannot schedule it. */
  readonly scheduleArduinoWake?: (
    hostDueMicroseconds: number,
    dispatch: () => void,
  ) => (() => void) | null;
  readonly onResult: (
    result: SolveResult,
    ledTemporal?: ElectronicsLedTemporalObservation,
    clockProfileId?: NonNullable<ElectronicsTimedState['continuation']>['clockProfileId'],
    earlierScans?: readonly DisplaySample[],
  ) => void;
  readonly onCommittedHorizon?: (committedHorizonMicroseconds: number) => void;
  readonly onSerialProjection?: (serial: readonly ElectronicsArduinoSerialProjection[]) => void;
  readonly onFailure: (failure: SimulationFailure) => void;
}

interface SimulationTarget {
  readonly sampled?: boolean;
  readonly clockRevision?: number;
  readonly requestedHorizonMicroseconds: number;
}

const RUNTIME_INPUT_OBSERVATION_WINDOW_MICROSECONDS = 100_000;
// Limit complete observations to 25 ms of model time even during catch-up.
// A 100 ms observation grid aliases a 50 ms HIGH / 50 ms LOW sketch.
const COMPLETE_OBSERVATION_WINDOW_MICROSECONDS = LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS;

function boundedInputObservationHorizon(
  eventAtMicroseconds: number,
  ceilingMicroseconds: number,
): number {
  return Math.max(
    eventAtMicroseconds,
    Math.min(
      ceilingMicroseconds,
      eventAtMicroseconds + RUNTIME_INPUT_OBSERVATION_WINDOW_MICROSECONDS,
    ),
  );
}

interface EchoClock {
  readonly runtime?: {
    readonly echoStartMicroseconds?: number;
    readonly echoEndMicroseconds?: number;
    readonly echoReleaseMicroseconds?: number;
    readonly echoDecisionMicroseconds?: number;
  };
}

// A timer can lend this request its remaining sleep, never the next one.
// A pulse timeout is not a sleep guarantee: a pin edge can unblock it early.
function waitingWindow(
  snapshot: ArduinoWakeSnapshot & { hcSr04?: EchoClock[]; pingUltrasonic?: EchoClock[] },
  committed: number,
  activeWindow: number,
  previousWait: number | undefined,
): number | undefined {
  if (!snapshot.boards?.length) return;
  let window = COMPLETE_OBSERVATION_WINDOW_MICROSECONDS;
  let pulse = false;
  for (const { runtime } of snapshot.boards) {
    if (!runtime) return;
    const serial = runtime.serial as { wait?: unknown } | undefined;
    const gap = Math.round((runtime.resumeAtMs ?? 0) * 1000) - committed;
    if (!Number.isSafeInteger(gap) || gap <= 1 || serial?.wait) return;
    window = Math.min(window, gap);
    pulse ||= Boolean(runtime.pulseWait || runtime.ultrasonicAdapter);
  }
  if (!pulse) return window;
  // During a scheduled echo, grow the probe separately from the cost of
  // the active loop. Respect the earliest edge and never trust a sensor
  // beyond one physics quantum: another GPIO may wake first.
  let edge = Number.POSITIVE_INFINITY;
  for (const { runtime } of [...(snapshot.hcSr04 ?? []), ...(snapshot.pingUltrasonic ?? [])]) {
    for (const at of [
      runtime?.echoStartMicroseconds,
      runtime?.echoEndMicroseconds,
      runtime?.echoReleaseMicroseconds,
      runtime?.echoDecisionMicroseconds,
    ])
      if (at !== undefined && Number.isSafeInteger(at) && at > committed)
        edge = Math.min(edge, at - committed);
  }
  const probe = Number.isFinite(edge)
    ? Math.max(activeWindow, previousWait ?? 0) * 2
    : activeWindow;
  return Math.min(window, edge, 1_000, probe);
}

export class ElectronicsLiveSimulationWorkerController {
  private generationId: number | null = null;
  private projectSessionId: string | null = null;
  private callbacks: LiveSimulationWorkerCallbacks | null = null;
  private canonicalDocument: SchematicDocument | null = null;
  private lastRuntimeDocument: SchematicDocument | null = null;
  private dispatchedDocument: SchematicDocument | null = null;
  private timedState: ElectronicsTimedState = resetElectronicsTimedState();
  private latestTarget: SimulationTarget | null = null;
  private startupTarget: SimulationTarget | null = null;
  private continuationTarget: SimulationTarget | null = null;
  private inputTarget: SimulationTarget | null = null;
  private earlierScans: DisplaySample[] = [];
  private pendingInputEvents: ElectronicsTimedInputEvent[] = [];
  private inputEventLimit: number | null = null;
  private acceptedInputEventCount = 0;
  private inFlightInputEventCount = 0;
  private inputBudgetExhausted = false;
  private publishedInputBudget: LiveSimulationInputBudget | null = null;
  private lastInputEventAtMicroseconds = -1;
  private readonly pointerTiming = new LivePointerTiming();
  private get gestures() {
    return this.callbacks?.liveClock?.gestures;
  }
  private horizonOffsetMicroseconds = 0;
  private acknowledgedWake: ArduinoWake | null = null;
  private balancedWakeDeadline: number | null = null;
  private hostDemandRevision = 0;
  private refreshOnReceipt: object | null = null;
  private preparedWake: {
    readonly id: string;
    readonly document: SchematicDocument;
    readonly state: ElectronicsTimedState;
    readonly horizon: number;
  } | null = null;
  private wakeReservation: { readonly token: object; readonly cancel: () => void } | null = null;
  private observationWindowMicroseconds = COMPLETE_OBSERVATION_WINDOW_MICROSECONDS;
  private adaptiveWindowMicroseconds = COMPLETE_OBSERVATION_WINDOW_MICROSECONDS;
  private waitWindowMicroseconds: number | undefined;
  private get dispatchWindowMicroseconds() {
    return Math.min(
      this.observationWindowMicroseconds,
      this.waitWindowMicroseconds ?? this.adaptiveWindowMicroseconds,
    );
  }
  private firstPositiveObservation = false;
  private inFlight = false;
  private inFlightKind: 'preflight' | 'advance' | null = null;
  private paused = false;
  private resuming = false;
  private heldAdvance: {
    generationId: number;
    target: SimulationTarget;
    advance: SimulationClockDelivery;
    inputEventCount: number;
  } | null = null;
  private readonly serialPrograms = new Map<
    string,
    { fingerprint: string | undefined; revision: number }
  >();

  constructor(
    private readonly executor: ElectronicsSimulationWorkerExecutor = ElectronicsSimulationWorkerClient.forLiveController(),
    private readonly inputTiming: 'exact' | 'pointer' = 'exact',
  ) {}

  start(
    projectSessionId: string,
    document: SchematicDocument,
    callbacks: LiveSimulationWorkerCallbacks,
  ): void {
    this.stop();
    if (
      callbacks.inputEventLimit !== undefined &&
      (!Number.isSafeInteger(callbacks.inputEventLimit) || callbacks.inputEventLimit < 1)
    ) {
      callbacks.onFailure(
        new SimulationFailure('runtime', 'input-event-limit-invalid', 'Некорректный лимит входов.'),
      );
      return;
    }
    this.projectSessionId = projectSessionId;
    this.callbacks = callbacks;
    this.inputEventLimit = callbacks.inputEventLimit ?? null;
    this.beginGeneration(document, 0);
  }

  update(document: SchematicDocument, hostHorizonMicroseconds: number, receivedUs?: number): void {
    if (
      this.generationId === null ||
      !Number.isSafeInteger(hostHorizonMicroseconds) ||
      hostHorizonMicroseconds < 0
    ) {
      return;
    }
    const canonicalHorizon = Math.max(0, hostHorizonMicroseconds - this.horizonOffsetMicroseconds);
    const previousDocument = this.lastRuntimeDocument;
    if (!previousDocument || !sameCanonicalStructure(previousDocument, document)) {
      this.horizonOffsetMicroseconds = hostHorizonMicroseconds;
      this.beginGeneration(document, 0);
      return;
    }

    if (
      this.balancedWakeDeadline !== null &&
      previousDocument !== document &&
      !sameArduinoSources(previousDocument, document)
    )
      this.balancedWakeDeadline = null;
    this.canonicalDocument = withEditorArduinoSources(
      this.canonicalDocument ?? previousDocument,
      document,
    );
    const committed = this.timedState.continuation?.committedHorizonMicroseconds ?? 0;
    const eventAtMicroseconds = Math.max(committed + 1, this.lastInputEventAtMicroseconds + 1);
    let events = timedRuntimeEvents(previousDocument, document, eventAtMicroseconds);
    if (this.gestures) events = this.gestures.acknowledge(events, this.callbacks?.liveClock);
    this.refreshOnReceipt = !this.paused && !events.length ? {} : null;
    if (this.inputTiming === 'pointer' && events.length) {
      const sample =
        events.length === 1 &&
        events[0]?.operation === 'wiperPosition' &&
        !this.paused &&
        this.callbacks?.liveClock?.enabled() &&
        document.components.some((c) => c.kind === 'seven-segment') &&
        this.timedState.continuation?.clockProfileId === 'electrothermal-v1'
          ? this.callbacks.liveClock.wiperTime(events[0].targetId)
          : undefined;
      // Preserve the timestamp of the gesture, not the later React commit.
      // Already confirmed history and earlier inputs are immutable.
      if (sample !== undefined && Number.isSafeInteger(sample) && sample > eventAtMicroseconds)
        events = [{ ...events[0]!, atMicroseconds: this.gestureTime(sample, events[0]!.targetId) }];
      events = this.pointerTiming.place(
        previousDocument,
        document,
        events,
        this.pendingInputEvents,
        this.observationWindowMicroseconds,
        this.paused || events[0]!.atMicroseconds > eventAtMicroseconds ? undefined : receivedUs,
      );
    }
    this.lastRuntimeDocument = document;
    const requestedHorizonMicroseconds = this.enqueueInputEvents(events, canonicalHorizon);
    if (requestedHorizonMicroseconds === null) return;
    if (
      this.inFlight &&
      this.inFlightKind === 'preflight' &&
      requestedHorizonMicroseconds === 0 &&
      events.length === 0 &&
      this.latestTarget === null
    ) {
      return;
    }
    this.latestTarget = {
      requestedHorizonMicroseconds: Math.max(
        requestedHorizonMicroseconds,
        this.latestTarget?.requestedHorizonMicroseconds ?? 0,
      ),
    };
    this.pump();
  }

  private gestureTime(at: number, id: string) {
    return (
      this.gestures?.place(
        at,
        id,
        this.committedHorizonMicroseconds,
        this.observationWindowMicroseconds,
        this.lastInputEventAtMicroseconds + 1,
      ) ?? at
    );
  }

  /** Admit a native gesture before the UI renders it. A timer or deferred
   * React update must never invent a second input from the same gesture. */
  sampleWiper(
    document: SchematicDocument,
    id: string,
    position: number,
    at: number,
    order: number,
  ): void {
    const clock = this.callbacks?.liveClock;
    if (
      !clock?.enabled() ||
      this.generationId === null ||
      this.paused ||
      this.inputTiming !== 'pointer' ||
      document !== this.lastRuntimeDocument ||
      this.timedState.continuation?.clockProfileId !== 'electrothermal-v1'
    )
      return;
    const horizon = clock.gestures.admit(
      document,
      id,
      position,
      at,
      order,
      clock,
      this.horizonOffsetMicroseconds,
    );
    if (horizon === undefined) return;
    this.pointerTiming.clearTravel();
    this.queueCommand(
      {
        targetId: id,
        operation: 'wiperPosition',
        payload: position,
        atMicroseconds: this.gestureTime(at, id),
      },
      horizon,
    );
  }

  sendSerialRx(componentId: string, text: string, hostHorizonMicroseconds: number): void {
    if (
      this.generationId === null ||
      !this.canonicalDocument?.components.some(
        (component) => component.id === componentId && component.componentTypeId === 'arduino-uno',
      ) ||
      !text ||
      text.length > 1024 ||
      !Number.isSafeInteger(hostHorizonMicroseconds) ||
      hostHorizonMicroseconds < 0
    )
      return;
    const canonicalHorizon = Math.max(0, hostHorizonMicroseconds - this.horizonOffsetMicroseconds);
    const committed = this.timedState.continuation?.committedHorizonMicroseconds ?? 0;
    const atMicroseconds = Math.max(committed + 1, this.lastInputEventAtMicroseconds + 1);
    this.queueCommand(
      { atMicroseconds, targetId: componentId, operation: 'serialRx', payload: text },
      canonicalHorizon,
    );
  }

  private queueCommand(event: ElectronicsTimedInputEvent, canonicalHorizon: number) {
    const requestedHorizonMicroseconds = this.enqueueInputEvents([event], canonicalHorizon);
    if (requestedHorizonMicroseconds === null) return;
    this.latestTarget = {
      requestedHorizonMicroseconds: Math.max(
        requestedHorizonMicroseconds,
        this.latestTarget?.requestedHorizonMicroseconds ?? 0,
      ),
    };
    this.pump();
  }

  restart(document: SchematicDocument): void {
    if (this.generationId === null || !this.projectSessionId) return;
    this.horizonOffsetMicroseconds = 0;
    this.beginGeneration(document, 0);
  }

  get committedHorizonMicroseconds(): number {
    return this.timedState.continuation?.committedHorizonMicroseconds ?? 0;
  }

  /** A lower bound on the next change, never permission to advance model time. */
  get confirmedIdleUntilMicroseconds(): number | undefined {
    if (
      !this.acknowledgedWake?.coalesceIdlePolls ||
      this.paused ||
      this.resuming ||
      this.inFlight ||
      this.pendingInputEvents.length ||
      !this.canonicalDocument ||
      !sameArduinoSources(this.dispatchedDocument, this.canonicalDocument)
    )
      return undefined;
    return this.acknowledgedWake.dueMicroseconds;
  }

  get hasPendingAdvance(): boolean {
    return this.inFlightKind === 'advance';
  }

  get inputBudget(): LiveSimulationInputBudget | null {
    if (this.inputEventLimit === null) return null;
    const pending = this.pendingInputEvents.length;
    const admitted = this.acceptedInputEventCount + this.inFlightInputEventCount + pending;
    return {
      limit: this.inputEventLimit,
      admitted,
      accepted: this.acceptedInputEventCount,
      pending,
      inFlight: this.inFlightInputEventCount,
      exhausted: this.inputBudgetExhausted || admitted >= this.inputEventLimit,
    };
  }

  private publishInputBudget(): void {
    const budget = this.inputBudget;
    if (!budget) return;
    const previous = this.publishedInputBudget;
    if (
      previous?.limit === budget.limit &&
      previous.accepted === budget.accepted &&
      previous.pending === budget.pending &&
      previous.inFlight === budget.inFlight &&
      previous.exhausted === budget.exhausted
    )
      return;
    this.publishedInputBudget = budget;
    this.callbacks?.onInputBudget?.(budget);
  }

  /** A host transition drops obsolete wall demand, never input/continuation work. */
  reanchorHostDemand(): void {
    this.hostDemandRevision++;
    this.gestures?.reanchor();
    this.refreshOnReceipt = null;
    this.pointerTiming.clearTravel();
    this.balancedWakeDeadline = null;
    this.releaseWakeReservation();
    this.latestTarget =
      this.canonicalDocument && !sameArduinoSources(this.dispatchedDocument, this.canonicalDocument)
        ? { requestedHorizonMicroseconds: this.committedHorizonMicroseconds }
        : null;
  }

  setPaused(paused: boolean, reanchor?: (committedMicroseconds: number) => void): void {
    this.paused = paused;
    this.refreshOnReceipt = null;
    if (paused) {
      this.pointerTiming.clearTravel();
      this.balancedWakeDeadline = null;
      this.releaseWakeReservation();
      return;
    }
    if (this.resuming) {
      reanchor?.(this.committedHorizonMicroseconds);
      return;
    }
    this.resuming = true;
    this.reanchorHostDemand();
    const held = this.heldAdvance;
    this.heldAdvance = null;
    if (held)
      this.completeAdvance(held.generationId, held.target, held.advance, held.inputEventCount);
    reanchor?.(this.committedHorizonMicroseconds);
    this.resuming = false;
    this.pump();
  }

  stop(): void {
    const active = this.generationId !== null;
    this.clearGeneration();
    if (active) this.executor.cancelActiveGeneration();
  }

  dispose(): void {
    this.clearGeneration();
    this.executor.dispose();
  }

  private enqueueInputEvents(
    events: readonly ElectronicsTimedInputEvent[],
    canonicalHorizonMicroseconds: number,
  ): number | null {
    if (events.length === 0) return canonicalHorizonMicroseconds;
    const generationId = this.generationId;
    const budget = this.inputBudget;
    if (budget && budget.admitted + events.length > budget.limit) {
      this.inputBudgetExhausted = true;
      this.publishInputBudget();
      if (generationId !== null)
        this.fail(
          generationId,
          new SimulationFailure(
            'runtime',
            'input-event-limit',
            `Достигнут лимит ${budget.limit} входных событий. Сбросьте симуляцию для нового запуска.`,
          ),
        );
      return null;
    }
    this.balancedWakeDeadline = null;
    this.refreshOnReceipt = null;
    this.pendingInputEvents.push(...events);
    const lastAt = events[events.length - 1]!.atMicroseconds;
    this.lastInputEventAtMicroseconds = Math.max(this.lastInputEventAtMicroseconds, lastAt);
    this.inputTarget = {
      requestedHorizonMicroseconds: boundedInputObservationHorizon(
        lastAt,
        canonicalHorizonMicroseconds,
      ),
    };
    this.publishInputBudget();
    if (generationId !== this.generationId) return null;
    return Math.max(canonicalHorizonMicroseconds, lastAt);
  }

  private resetGenerationState(): void {
    this.refreshOnReceipt = null;
    this.releaseWakeReservation();
    this.acknowledgedWake = null;
    this.balancedWakeDeadline = null;
    this.timedState = resetElectronicsTimedState();
    this.gestures?.reset();
    this.dispatchedDocument = null;
    this.heldAdvance = null;
    this.continuationTarget = null;
    this.inputTarget = null;
    this.earlierScans = [];
    this.pendingInputEvents = [];
    this.acceptedInputEventCount = 0;
    this.inFlightInputEventCount = 0;
    this.inputBudgetExhausted = false;
    this.publishedInputBudget = null;
    this.lastInputEventAtMicroseconds = -1;
    this.pointerTiming.reset();
    this.firstPositiveObservation = false;
  }

  private beginGeneration(document: SchematicDocument, canonicalHorizonMicroseconds: number): void {
    const projectSessionId = this.projectSessionId;
    if (!projectSessionId) return;
    this.resetGenerationState();
    this.canonicalDocument = document;
    this.serialPrograms.clear();
    this.lastRuntimeDocument = document;
    this.latestTarget = { requestedHorizonMicroseconds: canonicalHorizonMicroseconds };
    this.startupTarget = { requestedHorizonMicroseconds: 0 };
    this.observationWindowMicroseconds = COMPLETE_OBSERVATION_WINDOW_MICROSECONDS;
    this.adaptiveWindowMicroseconds = COMPLETE_OBSERVATION_WINDOW_MICROSECONDS;
    this.waitWindowMicroseconds = undefined;
    this.callbacks?.onSerialProjection?.([]);
    const generationId = this.executor.beginGeneration(projectSessionId);
    this.generationId = generationId;
    this.inFlight = true;
    this.inFlightKind = 'preflight';
    this.callbacks?.onGenerationPending?.();
    this.publishInputBudget();
    if (generationId !== this.generationId) return;
    void this.executor
      .preflight(generationId, document)
      .then((result) => this.completePreflight(generationId, result, document))
      .catch((error) => this.fail(generationId, error));
  }

  private clearGeneration(): void {
    this.resetGenerationState();
    this.generationId = null;
    this.projectSessionId = null;
    this.callbacks = null;
    this.canonicalDocument = null;
    this.lastRuntimeDocument = null;
    this.latestTarget = null;
    this.startupTarget = null;
    this.inputEventLimit = null;
    this.horizonOffsetMicroseconds = 0;
    this.inFlight = false;
    this.inFlightKind = null;
    this.paused = false;
    this.resuming = false;
  }

  private retimePendingInputsAfterCommitted(
    committedMicroseconds: number,
    currentTargetMicroseconds: number,
  ): void {
    if (this.pendingInputEvents.length === 0) return;
    const earliestPendingMicrosecond = this.pendingInputEvents[0]!.atMicroseconds;
    const deltaMicroseconds = Math.max(0, committedMicroseconds + 1 - earliestPendingMicrosecond);
    if (deltaMicroseconds === 0) return;
    const retimed = this.pendingInputEvents.map((event) => ({
      ...event,
      atMicroseconds: event.atMicroseconds + deltaMicroseconds,
    }));
    this.pendingInputEvents = retimed;
    this.pointerTiming.retimed(retimed);
    const lastEventMicrosecond = retimed[retimed.length - 1]!.atMicroseconds;
    this.lastInputEventAtMicroseconds = Math.max(
      this.lastInputEventAtMicroseconds,
      lastEventMicrosecond,
    );
    const observationCeiling = Math.max(
      lastEventMicrosecond,
      currentTargetMicroseconds,
      this.latestTarget?.requestedHorizonMicroseconds ?? 0,
      this.continuationTarget?.requestedHorizonMicroseconds ?? 0,
    );
    this.inputTarget = {
      requestedHorizonMicroseconds: boundedInputObservationHorizon(
        lastEventMicrosecond,
        observationCeiling,
      ),
    };
    if (this.latestTarget) {
      this.latestTarget = {
        requestedHorizonMicroseconds: Math.max(
          this.latestTarget.requestedHorizonMicroseconds,
          lastEventMicrosecond,
        ),
      };
    }
  }

  private releaseWakeReservation(dispatching = false): void {
    const prepared = this.preparedWake;
    this.preparedWake = null;
    if (prepared && !dispatching && this.generationId !== null)
      this.executor.discardPreparedAdvance?.(this.generationId, prepared.id);
    const reservation = this.wakeReservation;
    this.wakeReservation = null;
    reservation?.cancel();
  }

  private shouldBalanceSleep(wake: ArduinoWake): boolean {
    return (
      wake.coalesceIdlePolls &&
      (wake.dueMicroseconds === this.balancedWakeDeadline ||
        wake.dueMicroseconds - this.committedHorizonMicroseconds > this.dispatchWindowMicroseconds)
    );
  }

  private reserveArduinoWake(
    horizon: number,
    generationId: number,
    isCurrent: () => boolean,
    proactive = false,
  ): boolean {
    const wake = this.acknowledgedWake;
    const schedule = this.callbacks?.scheduleArduinoWake;
    if (!schedule || !wake) return false;
    const ownsIdlePoll = () =>
      isCurrent() && this.acknowledgedWake === wake && this.pendingInputEvents.length === 0;

    // A quiet held state needs its next complete observation or its actual wake,
    // whichever comes first. The host still supplies the elapsed demand.
    const coalesceIdlePolls =
      wake.coalesceIdlePolls && this.callbacks?.allowIdlePollCoalescing?.() === true;
    if (!ownsIdlePoll()) return false;
    const committed = this.committedHorizonMicroseconds;
    const window = this.dispatchWindowMicroseconds;
    const gap = wake.dueMicroseconds - committed;
    const balanced = coalesceIdlePolls && this.shouldBalanceSleep(wake);
    const plan = planArduinoWake({
      wake,
      committed,
      horizon,
      window,
      coalesceIdlePolls,
      balanced,
      proactive,
      canPrepare: !!this.executor.prepareAdvance,
    });
    if (!plan) return false;
    const { due, preparationLead } = plan;
    const existingReservation = this.wakeReservation;
    if (existingReservation) return true;
    const hostDue = due + this.horizonOffsetMicroseconds;
    if (!Number.isSafeInteger(hostDue)) return false;
    const token = {};
    let fired = false;
    const cancel = schedule(hostDue, () => {
      fired = true;
      if (generationId !== this.generationId || this.wakeReservation?.token !== token) return;
      this.wakeReservation = null;
      // Use the same bounded host read as every existing dispatch. A timer
      // cannot force advancement to a model time that has not elapsed.
      if (proactive && isCurrent()) this.latestTarget = { requestedHorizonMicroseconds: committed };
      this.pump('reserved-wake');
    });
    if (!cancel) return false;
    if (!ownsIdlePoll() || fired || this.wakeReservation) {
      // The host may have installed a newer timer during the callback.
      if (this.wakeReservation?.cancel !== cancel) cancel();
      return this.wakeReservation !== null;
    }
    this.wakeReservation = { token, cancel };
    // Prepare the last refresh of a two-span sleep. For a longer hold
    // do so only if the measured lag consumes the remaining slack in
    // those two windows. Admission still uses the real host clock.
    const prepareRefresh =
      balanced &&
      gap > window &&
      gap <= 2 * window &&
      (this.balancedWakeDeadline !== wake.dueMicroseconds || gap + preparationLead > 2 * window);
    this.balancedWakeDeadline = balanced ? wake.dueMicroseconds : null;
    const document = this.canonicalDocument;
    const runtimeDocument = this.lastRuntimeDocument;
    if (
      coalesceIdlePolls &&
      (due === wake.dueMicroseconds || prepareRefresh) &&
      document &&
      runtimeDocument &&
      this.executor.prepareAdvance
    ) {
      const state = this.timedState;
      // Only the real wake needs the next instruction boundary after loop().
      const target = due === wake.dueMicroseconds ? Math.min(due + 1, committed + window) : due;
      const id = this.executor.prepareAdvance(generationId, document, state, target);
      if (
        id &&
        this.wakeReservation?.token === token &&
        this.lastRuntimeDocument === runtimeDocument &&
        this.timedState === state &&
        ownsIdlePoll()
      )
        this.preparedWake = {
          id,
          document: runtimeDocument,
          state,
          horizon: target,
        };
    }
    return true;
  }

  private pump(trigger: 'ordinary' | 'reserved-wake' | 'receipt' = 'ordinary'): void {
    const generationId = this.generationId;
    const document = this.canonicalDocument;
    let pendingTarget =
      this.startupTarget ?? this.inputTarget ?? this.continuationTarget ?? this.latestTarget;
    if (
      generationId === null ||
      !document ||
      this.inFlight ||
      this.resuming ||
      (this.paused && (!pendingTarget || pendingTarget !== this.startupTarget))
    )
      return;
    if (!pendingTarget) {
      const wake = this.acknowledgedWake;
      const callbacks = this.callbacks;
      if (
        !wake ||
        !wake.coalesceIdlePolls ||
        !callbacks?.readHostHorizonMicroseconds ||
        this.wakeReservation ||
        this.firstPositiveObservation ||
        !sameArduinoSources(this.dispatchedDocument, document)
      )
        return;
      const revision = this.hostDemandRevision;
      const ownsIdle = () =>
        generationId === this.generationId &&
        document === this.canonicalDocument &&
        revision === this.hostDemandRevision &&
        !this.inFlight &&
        !this.resuming &&
        !this.paused &&
        !this.startupTarget &&
        !this.inputTarget &&
        !this.continuationTarget &&
        !this.latestTarget;
      const hostHorizon = callbacks.readHostHorizonMicroseconds();
      if (
        ownsIdle() &&
        hostHorizon !== null &&
        Number.isSafeInteger(hostHorizon) &&
        hostHorizon >= this.horizonOffsetMicroseconds
      ) {
        const horizon = hostHorizon - this.horizonOffsetMicroseconds;
        // A busy main thread can receive a completed slice after the next
        // confirmed MCU wake. There is then no future deadline to arm. Use
        // the same elapsed demand as a poll, with all ordinary dispatch caps.
        if (
          callbacks.scheduleArduinoWake &&
          horizon >= wake.dueMicroseconds &&
          wake.dueMicroseconds > this.committedHorizonMicroseconds &&
          !this.pendingInputEvents.length &&
          callbacks.allowIdlePollCoalescing?.() === true
        ) {
          if (ownsIdle() && wake === this.acknowledgedWake && !this.pendingInputEvents.length) {
            this.latestTarget = { requestedHorizonMicroseconds: horizon };
            this.pump();
          }
          return;
        }
        if (ownsIdle()) this.reserveArduinoWake(horizon, generationId, ownsIdle, true);
      }
      return;
    }
    const isCurrent = () =>
      generationId === this.generationId &&
      document === this.canonicalDocument &&
      !this.inFlight &&
      !this.resuming &&
      (!this.paused || pendingTarget === this.startupTarget) &&
      pendingTarget ===
        (this.startupTarget ?? this.inputTarget ?? this.continuationTarget ?? this.latestTarget);
    // Only a new host sample can grant a second, already elapsed slice.
    // Saved targets may outlive a reanchor or a change in playback rate.
    let elapsed = trigger === 'receipt' ? pendingTarget.requestedHorizonMicroseconds : 0;
    // Refresh once per external poll. A slow reply must not keep
    // extending the same target faster than the Worker can reach it.
    const wiper =
      pendingTarget === this.inputTarget &&
      this.pendingInputEvents.every((e) => e.operation === 'wiperPosition') &&
      document.components.some((c) => c.kind === 'seven-segment') &&
      this.pendingInputEvents.at(-1);
    if (
      trigger !== 'receipt' &&
      (pendingTarget === this.latestTarget || wiper) &&
      this.callbacks?.readHostHorizonMicroseconds
    ) {
      const host = this.callbacks.readHostHorizonMicroseconds();
      if (!isCurrent()) return;
      if (host === null || !Number.isSafeInteger(host) || host < 0) {
        if (!wiper) return;
      } else {
        const horizon = Math.max(0, host - this.horizonOffsetMicroseconds);
        elapsed = horizon;
        const demand = wiper
          ? boundedInputObservationHorizon(wiper.atMicroseconds, horizon)
          : horizon;
        const prior = pendingTarget.requestedHorizonMicroseconds;
        pendingTarget = {
          sampled: true,
          requestedHorizonMicroseconds:
            !wiper && trigger === 'reserved-wake'
              ? demand
              : pendingTarget.sampled
                ? prior
                : Math.max(prior, demand),
        };
        if (wiper) this.inputTarget = pendingTarget;
        else this.latestTarget = pendingTarget;
      }
    }
    const committed = this.timedState.continuation?.committedHorizonMicroseconds ?? 0;
    const isStartup = pendingTarget === this.startupTarget;
    // A held presentation cursor is not new electrical work. Preserve equal-time
    // yielded observations, live inputs and editor source synchronization.
    if (
      pendingTarget === this.latestTarget &&
      this.pendingInputEvents.length === 0 &&
      pendingTarget.requestedHorizonMicroseconds <= committed &&
      sameArduinoSources(this.dispatchedDocument, document)
    ) {
      this.latestTarget = null;
      const wake = this.acknowledgedWake;
      if (wake && this.shouldBalanceSleep(wake)) this.pump();
      return;
    }
    if (
      pendingTarget === this.latestTarget &&
      this.pendingInputEvents.length === 0 &&
      !this.firstPositiveObservation &&
      sameArduinoSources(this.dispatchedDocument, document) &&
      this.reserveArduinoWake(pendingTarget.requestedHorizonMicroseconds, generationId, isCurrent)
    )
      return;
    if (!isCurrent()) return;
    const prepared = this.preparedWake;
    this.releaseWakeReservation(true);
    if (!isCurrent()) return;
    // An input can commit beyond the presentation-limited host tick. Older
    // demand may observe the same committed time but must never rewind it.
    const target = isStartup
      ? pendingTarget
      : {
          requestedHorizonMicroseconds: Math.max(
            committed,
            Math.min(
              pendingTarget.requestedHorizonMicroseconds,
              committed +
                (this.firstPositiveObservation &&
                pendingTarget === this.latestTarget &&
                this.pendingInputEvents.length === 0
                  ? Math.min(1000, this.dispatchWindowMicroseconds)
                  : this.dispatchWindowMicroseconds),
            ),
          ),
        };
    // The host must independently reach the sleep boundary before any prepared
    // work can be committed. Input, source and generation changes use normal work.
    const admitted =
      prepared &&
      prepared.document === this.lastRuntimeDocument &&
      prepared.state === this.timedState &&
      pendingTarget === this.latestTarget &&
      !this.pendingInputEvents.length &&
      target.requestedHorizonMicroseconds >= prepared.horizon
        ? prepared
        : null;
    const next = target.requestedHorizonMicroseconds + COMPLETE_OBSERVATION_WINDOW_MICROSECONDS;
    const noInput = pendingTarget === this.latestTarget && !this.pendingInputEvents.length;
    const fullWindow =
      !admitted &&
      (noInput || !!wiper) &&
      committed > 0 &&
      this.timedState.continuation?.clockProfileId === 'electrothermal-v1' &&
      target.requestedHorizonMicroseconds - committed ===
        COMPLETE_OBSERVATION_WINDOW_MICROSECONDS &&
      elapsed >= target.requestedHorizonMicroseconds &&
      sameArduinoSources(this.dispatchedDocument, document);
    const scan = fullWindow && document.components.some((c) => c.kind === 'seven-segment');
    const mixed =
      fullWindow &&
      (scan || document.components.some((c) => c.componentTypeId === 'l298n-motor-driver'));
    const clock = mixed ? this.callbacks?.liveClock : undefined;
    const { clockEnd, warmThrough } =
      clock?.window(
        !!scan,
        this.horizonOffsetMicroseconds,
        target.requestedHorizonMicroseconds,
        COMPLETE_OBSERVATION_WINDOW_MICROSECONDS,
      ) ?? {};
    if (!isCurrent()) return;
    if (
      scan &&
      noInput &&
      clockEnd === undefined &&
      elapsed < next &&
      this.callbacks?.readPreparationHorizonMicroseconds
    ) {
      // The display may still be one scan behind. A private calculation can
      // overlap that paint, but the next ordinary poll keeps its original cap.
      const clock = this.callbacks.readPreparationHorizonMicroseconds();
      if (!isCurrent()) return;
      if (clock !== null && Number.isSafeInteger(clock))
        elapsed = clock - this.horizonOffsetMicroseconds;
    }
    const pair = mixed && noInput && elapsed >= next;
    const preparation: [id?: string | undefined, through?: number | undefined, clock?: number] =
      admitted
        ? [admitted.id]
        : clockEnd !== undefined
          ? [undefined, warmThrough, clockEnd]
          : pair
            ? [undefined, next]
            : [];
    // Complete time zero before pursuing host ticks or inputs queued after Start.
    if (!isStartup) {
      if (this.inputTarget) this.inputTarget = null;
      else if (this.continuationTarget) this.continuationTarget = null;
      // Keep the full host demand until ready responses actually satisfy it.
    }
    const inputEvents = isStartup ? [] : this.pendingInputEvents;
    if (!isStartup) this.pendingInputEvents = [];
    this.inFlightInputEventCount = inputEvents.length;
    this.inFlight = true;
    this.inFlightKind = 'advance';
    this.dispatchedDocument = document;
    const sent =
      clockEnd === undefined ? target : { ...target, clockRevision: this.hostDemandRevision };
    // A long timer-only request says nothing about the cost of the busy loop
    // it wakes up. Retain the previous estimate until that loop runs again.
    const measure =
      (this.waitWindowMicroseconds ?? 0) > this.adaptiveWindowMicroseconds
        ? undefined
        : this.callbacks?.observationClockMs;
    const sentAt = measure?.();
    void this.executor
      .advance(
        generationId,
        document,
        this.timedState,
        target.requestedHorizonMicroseconds,
        inputEvents,
        ...preparation,
      )
      .then((advance) => {
        if (
          measure &&
          sentAt !== undefined &&
          generationId === this.generationId &&
          advance.executionStatus === 'ready' &&
          advance.committedHorizonMicroseconds > committed
        ) {
          const elapsedMs = measure() - sentAt;
          const progress = advance.committedHorizonMicroseconds - committed;
          // A busy sketch can take seconds per model millisecond. Aim for 100 ms
          // between chances to deliver Serial/sensor input. Recover gradually on
          // cheap replies. Never advance the clock or drop outstanding demand.
          if (elapsedMs > 0)
            this.adaptiveWindowMicroseconds = Math.min(
              COMPLETE_OBSERVATION_WINDOW_MICROSECONDS,
              this.adaptiveWindowMicroseconds * 2,
              Math.max(32, Math.floor((progress * 100) / elapsedMs)),
            );
        }
        this.completeAdvance(generationId, sent, advance, inputEvents.length);
      })
      .catch((error) => this.fail(generationId, error));
    this.publishInputBudget();
  }

  private async completePreflight(
    generationId: number,
    result: SolveResult,
    document: SchematicDocument,
  ): Promise<void> {
    if (generationId !== this.generationId) return;
    this.inFlight = false;
    this.inFlightKind = null;
    const failure = preflightFailure(result);
    if (failure) {
      this.fail(generationId, failure);
      return;
    }
    this.pump();
    if (
      generationId === this.generationId &&
      this.lastRuntimeDocument === document &&
      this.pendingInputEvents.length === 0 &&
      !this.paused
    ) {
      try {
        await this.callbacks?.onPreflightAssets?.(result, document);
      } catch {
        // The timed request already owns the run. Its regular asset request
        // and diagnostics remain authoritative if optional warming fails.
      }
    }
  }

  private completeAdvance(
    generationId: number,
    target: SimulationTarget,
    advance: SimulationClockDelivery,
    inputEventCount: number,
  ): void {
    if (generationId !== this.generationId) return;
    if (this.paused && target !== this.startupTarget) {
      this.heldAdvance = { generationId, target, advance, inputEventCount };
      return;
    }
    // Keep the lane busy across both callbacks, including reentrant edits.
    // A clock change or new input can invalidate the uncommitted interval.
    const following = advance.following;
    this.inFlight = !!following;
    this.inFlightKind = following ? 'advance' : null;
    this.inFlightInputEventCount = 0;
    const refresh = this.refreshOnReceipt;
    if (advance.executionStatus === 'fault') {
      this.fail(generationId, timedAdvanceFailure(advance));
      return;
    }
    if (advance.executionStatus === 'ready' && target === this.startupTarget) {
      if (
        advance.requestedHorizonMicroseconds !== 0 ||
        advance.committedHorizonMicroseconds !== 0
      ) {
        this.fail(
          generationId,
          new Error('Initial Electronics observation must be complete at zero.'),
        );
        return;
      }
      if (advance.result) this.callbacks?.onInitialReceipt?.();
      if (generationId !== this.generationId) return;
    }
    this.acceptedInputEventCount += inputEventCount;
    const previouslyCommitted = this.timedState.continuation?.committedHorizonMicroseconds ?? 0;
    this.timedState = advance.state;
    // UI-only identity from the accepted MCU state: source text or TX contents
    // cannot distinguish a reset with identical output from a retained stream.
    const fingerprints = new Map<string, string>();
    this.acknowledgedWake = null;
    const previousWait = this.waitWindowMicroseconds;
    this.waitWindowMicroseconds = undefined;
    try {
      const snapshot = JSON.parse(
        advance.state.continuation?.serializedState ?? '{}',
      ) as ArduinoWakeSnapshot;
      for (const board of snapshot.boards ?? [])
        if (typeof board.runtime?.programFingerprint === 'string')
          fingerprints.set(board.componentId, board.runtime.programFingerprint);
      if (this.callbacks?.observationClockMs && advance.executionStatus === 'ready')
        this.waitWindowMicroseconds = waitingWindow(
          snapshot,
          advance.committedHorizonMicroseconds,
          this.adaptiveWindowMicroseconds,
          previousWait,
        );
      this.acknowledgedWake = acknowledgedArduinoWake(advance, snapshot, this.balancedWakeDeadline);
    } catch {
      // An absent/invalid optional continuation supplies no program identity or wake.
      fingerprints.clear();
    }
    if (
      !this.acknowledgedWake?.coalesceIdlePolls ||
      this.acknowledgedWake.dueMicroseconds !== this.balancedWakeDeadline
    )
      this.balancedWakeDeadline = null;
    const serial = advance.serial.map((entry) => {
      const fingerprint = fingerprints.get(entry.componentId);
      const previous = this.serialPrograms.get(entry.componentId);
      const revision = (previous?.revision ?? 0) + (previous?.fingerprint !== fingerprint ? 1 : 0);
      this.serialPrograms.set(entry.componentId, { fingerprint, revision });
      return {
        ...entry,
        streamGeneration: `${this.projectSessionId}:${generationId}:${revision}`,
      };
    });
    this.callbacks?.onSerialProjection?.(serial);
    if (generationId !== this.generationId) return;
    this.retimePendingInputsAfterCommitted(
      advance.committedHorizonMicroseconds,
      target.requestedHorizonMicroseconds,
    );
    if (advance.executionStatus === 'yielded') {
      if (target !== this.startupTarget) {
        const progress = advance.committedHorizonMicroseconds - previouslyCommitted;
        if (progress > 0)
          this.observationWindowMicroseconds = Math.min(
            this.observationWindowMicroseconds,
            progress,
          );
        // A yielded checkpoint is not a frame. Ask the same engine to complete
        // an observation at C instead of withholding frames until the old H.
        // latestTarget still retains all outstanding host/input demand.
        this.continuationTarget = {
          requestedHorizonMicroseconds: advance.committedHorizonMicroseconds,
        };
      }
      this.publishInputBudget();
      this.pump();
      return;
    }
    if (
      this.latestTarget &&
      this.latestTarget.requestedHorizonMicroseconds <= advance.committedHorizonMicroseconds &&
      this.canonicalDocument !== null &&
      sameArduinoSources(this.dispatchedDocument, this.canonicalDocument)
    ) {
      this.latestTarget = null;
    }
    if (
      this.continuationTarget &&
      this.continuationTarget.requestedHorizonMicroseconds <= advance.committedHorizonMicroseconds
    ) {
      this.continuationTarget = null;
    }
    if (!advance.result) {
      this.fail(generationId, new Error('Ready Electronics timed advance omitted its result.'));
      return;
    }
    if (advance.committedHorizonMicroseconds > 0) this.firstPositiveObservation = false;
    const isStartup = target === this.startupTarget;
    const completedDocument = this.dispatchedDocument;
    if (isStartup) {
      this.firstPositiveObservation = this.callbacks?.readHostHorizonMicroseconds !== undefined;
      this.startupTarget = null;
      // Only the editor prepares the zero checkpoint in parallel. One microsecond
      // stops before the first MCU instruction. Only elapsed time can claim it.
      const runtime = this.lastRuntimeDocument;
      if (
        this.firstPositiveObservation &&
        this.callbacks?.onInitialReady &&
        this.callbacks.scheduleArduinoWake &&
        this.callbacks.allowIdlePollCoalescing &&
        advance.state.continuation?.clockProfileId === 'electrothermal-events-v2' &&
        advance.ledTemporal?.components.length &&
        !this.paused &&
        !this.pendingInputEvents.length &&
        runtime &&
        completedDocument &&
        completedDocument === this.canonicalDocument &&
        this.executor.prepareAdvance
      ) {
        const state = this.timedState;
        const id = this.executor.prepareAdvance(generationId, completedDocument, state, 1);
        if (generationId !== this.generationId) return;
        if (
          id &&
          !this.paused &&
          !this.inFlight &&
          this.lastRuntimeDocument === runtime &&
          this.timedState === state
        )
          this.preparedWake = { id, document: runtime, state, horizon: 1 };
      }
      this.callbacks?.onInitialReady?.(this.horizonOffsetMicroseconds);
      if (generationId !== this.generationId) return;
    }
    const temporal =
      advance.ledTemporal?.toMicroseconds === advance.committedHorizonMicroseconds
        ? advance.ledTemporal
        : undefined;
    const last = this.earlierScans.at(-1)?.[1];
    const compatible =
      temporal?.sevenSegments?.length &&
      temporal.fromMicroseconds === previouslyCommitted &&
      completedDocument &&
      this.canonicalDocument &&
      sameArduinoSources(completedDocument, this.canonicalDocument);
    if (!compatible || temporal.fromMicroseconds !== last?.toMicroseconds) this.earlierScans = [];
    // Later wiper samples must not hide a completed scan during a continuous drag.
    const trackingWiper =
      compatible &&
      this.pendingInputEvents.every(
        (event) =>
          event.operation === 'wiperPosition' &&
          event.atMicroseconds > advance.committedHorizonMicroseconds,
      );
    if (isStartup || this.pendingInputEvents.length === 0 || trackingWiper) {
      const prior = this.earlierScans;
      this.earlierScans = [];
      this.callbacks?.onCommittedHorizon?.(advance.committedHorizonMicroseconds);
      if (generationId !== this.generationId) return;
      const profile = advance.state.continuation?.clockProfileId;
      if (prior.length) this.callbacks?.onResult(advance.result, temporal, profile, prior);
      else this.callbacks?.onResult(advance.result, temporal, profile);
    } else if (compatible && temporal) {
      // A later input suppresses publication, not the completed scan. Keep at
      // most five windows and deliver them only with the next contiguous result.
      if (this.earlierScans.length === 5) this.earlierScans.shift();
      this.earlierScans.push([advance.result, temporal]);
    }
    if (following) {
      const through =
        this.callbacks?.liveClock?.enabled() && !this.paused
          ? this.callbacks.readHostHorizonMicroseconds?.()
          : null;
      if (generationId !== this.generationId) return;
      if (
        through == null ||
        !Number.isSafeInteger(through) ||
        through - this.horizonOffsetMicroseconds < following.committedHorizonMicroseconds ||
        target.clockRevision !== this.hostDemandRevision ||
        this.paused ||
        this.pendingInputEvents.some(
          (e) => e.atMicroseconds <= following.committedHorizonMicroseconds,
        ) ||
        !this.canonicalDocument ||
        !sameArduinoSources(completedDocument, this.canonicalDocument)
      ) {
        this.inFlight = false;
        this.inFlightKind = null;
        this.publishInputBudget();
        this.pump();
        return;
      }
      this.completeAdvance(
        generationId,
        { requestedHorizonMicroseconds: following.requestedHorizonMicroseconds },
        following,
        0,
      );
      return;
    }
    const callbacks = this.callbacks;
    if (isStartup && completedDocument && callbacks?.readHostHorizonMicroseconds) {
      const revision = this.hostDemandRevision;
      requestInitialArduinoTime({
        offset: this.horizonOffsetMicroseconds,
        current: () =>
          generationId === this.generationId &&
          revision === this.hostDemandRevision &&
          this.canonicalDocument === completedDocument &&
          this.firstPositiveObservation &&
          !this.startupTarget &&
          !this.paused &&
          !this.inFlight &&
          !this.wakeReservation,
        read: callbacks.readHostHorizonMicroseconds,
        request: (elapsed) => {
          this.latestTarget = {
            requestedHorizonMicroseconds: Math.max(
              elapsed,
              this.latestTarget?.requestedHorizonMicroseconds ?? 0,
            ),
          };
          this.pump();
        },
        schedule: callbacks.onInitialReady ? callbacks.scheduleArduinoWake : undefined,
        reserve: (cancel) => {
          const token = {};
          this.wakeReservation = { token, cancel };
          return () => {
            if (this.wakeReservation?.token === token) this.wakeReservation = null;
          };
        },
      });
    }
    this.publishInputBudget();
    // A real host tick may already be a whole interval old when the reply
    // arrives. Supply the next bounded demand before any queued paint. At
    // most one refill per external poll, never a self-renewing timer.
    if (
      !isStartup &&
      refresh &&
      this.refreshOnReceipt === refresh &&
      callbacks?.readHostHorizonMicroseconds &&
      advance.state.continuation?.clockProfileId === 'electrothermal-v1' &&
      (compatible ||
        completedDocument?.components.some((c) => c.componentTypeId === 'l298n-motor-driver'))
    ) {
      this.refreshOnReceipt = null;
      const revision = this.hostDemandRevision;
      const idle = () =>
        generationId === this.generationId &&
        revision === this.hostDemandRevision &&
        this.refreshOnReceipt === null &&
        completedDocument === this.canonicalDocument &&
        this.timedState === advance.state &&
        !this.inFlight &&
        !this.resuming &&
        !this.paused &&
        !this.startupTarget &&
        !this.latestTarget &&
        !this.inputTarget &&
        !this.continuationTarget &&
        !this.pendingInputEvents.length;
      const host = idle() ? callbacks.readHostHorizonMicroseconds() : null;
      if (
        host !== null &&
        Number.isSafeInteger(host) &&
        idle() &&
        host - this.horizonOffsetMicroseconds - advance.committedHorizonMicroseconds >= 10_000
      ) {
        this.latestTarget = {
          sampled: true,
          requestedHorizonMicroseconds: host - this.horizonOffsetMicroseconds,
        };
        this.pump('receipt');
        return;
      }
    }
    this.pump();
  }

  private fail(generationId: number, reason: unknown): void {
    if (generationId !== this.generationId) return;
    const callbacks = this.callbacks;
    const active = this.generationId !== null;
    this.clearGeneration();
    if (active) this.executor.cancelActiveGeneration();
    callbacks?.onFailure(workerFailure(reason));
  }
}
