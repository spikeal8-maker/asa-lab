import { photoresistorIllumination } from '@asa-lab/electronics/rendering';
import { resetElectronicsTimedState } from '@asa-lab/electronics/timed-state';
import type {
  ElectronicsArduinoSerialProjection,
  ElectronicsLedTemporalObservation,
  ElectronicsTimedInputEvent,
  ElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import type { ProductionStateValue, SchematicDocument, SolveResult } from '../api';
import {
  preflightFailure,
  SimulationFailure,
  timedAdvanceFailure,
  workerFailure,
} from './simulation-failure';
import { ElectronicsSimulationWorkerClient } from './simulation-worker-client';
import type { SimulationTimedAdvancePayload } from './simulation-worker-protocol';
import {
  acknowledgedArduinoWake,
  type ArduinoWake,
  type ArduinoWakeSnapshot,
} from './live-simulation-arduino-wake';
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
  ): Promise<SimulationTimedAdvancePayload>;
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
  /** Optional host ceiling; the canonical engine retains its own input limit. */
  readonly inputEventLimit?: number;
  readonly onInputBudget?: (budget: LiveSimulationInputBudget) => void;
  readonly onGenerationPending?: () => void;
  /** Allows mounting hidden native resources while the real time-zero request is in flight. */
  readonly onPreflightAssets?: (
    result: SolveResult,
    document: SchematicDocument,
  ) => void | Promise<void>;
  readonly onInitialReady?: (hostHorizonOffsetMicroseconds: number) => void;
  /** Read current bounded host demand at dispatch; null pauses ordinary host work. */
  readonly readHostHorizonMicroseconds?: () => number | null;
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
  readonly requestedHorizonMicroseconds: number;
}

const TIMED_STATE_PROPERTIES = [
  'temperatureCelsius',
  'moisturePercent',
  'motionDetected',
  'distanceMeters',
] as const;
const TIMED_CONTROL_PROPERTIES: Readonly<Record<string, readonly string[]>> = {
  'dc-motor': ['outputLoadTorqueNewtonMeter', 'shaftLocked'],
  gearmotor: ['outputLoadTorqueNewtonMeter', 'shaftLocked'],
  'ultrasonic-hc-sr04': ['echoAvailable'],
  'regulated-power-supply': ['voltageSetpointVolt', 'currentLimitAmp', 'outputEnabled'],
  'signal-generator': ['waveform', 'frequencyHz', 'amplitudeVpp', 'dcOffsetVolt', 'outputEnabled'],
  oscilloscope: ['voltsPerDivision', 'timePerDivisionMs', 'triggerLevelVolt', 'displayEnabled'],
  multimeter: ['measurementMode'],
};
const DISPLAY_ONLY_PROPERTIES: Readonly<Record<string, readonly string[]>> = {
  multimeter: ['meterRange'],
};
const ARDUINO_SOURCE_PROPERTY = 'arduinoSource' as const;
const RUNTIME_INPUT_OBSERVATION_WINDOW_MICROSECONDS = 100_000;
// A human tap may start and end while one frame is in flight. Give the
// sketch time to sample both levels, including a short release debounce.
// Recorded engine inputs and host-driven, exact timelines stay untouched.
const BUTTON_LEVEL_MIN_US = 30_000;
// Presentation requests are finite even when host demand accumulates faster than
// physics can advance. This does not change the engine's barriers/work budget.
// At most 25 ms separates complete observations, including during catch-up.
// A 100 ms observation grid aliases a 50 ms HIGH / 50 ms LOW sketch.
// This is a model-time bound, not a wall-time/throughput promise.
const COMPLETE_OBSERVATION_WINDOW_MICROSECONDS = LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS;
// Only defer the last ordinary poll before a known wake, within one host tick.
const ARDUINO_WAKE_RESERVATION_MICROSECONDS = 10_000;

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

function stripTimedRuntimeInputs(document: SchematicDocument): unknown {
  const withoutViewport = { ...document } as Partial<SchematicDocument>;
  delete withoutViewport.viewport;
  delete withoutViewport.annotations;
  if (withoutViewport.schemaVersion === 5) withoutViewport.schemaVersion = 4;
  return {
    ...withoutViewport,
    simulation: { ...document.simulation, running: false },
    components: document.components.map((component) => {
      const clone = { ...component } as typeof component & {
        state?: boolean;
        wiperPosition?: number;
        stateProperties?: Readonly<Record<string, ProductionStateValue>>;
      };
      delete clone.state;
      delete clone.wiperPosition;
      if (clone.stateProperties) {
        const stateProperties = { ...clone.stateProperties };
        for (const property of TIMED_STATE_PROPERTIES) delete stateProperties[property];
        if (component.kind === 'photoresistor') delete stateProperties.illumination;
        for (const property of TIMED_CONTROL_PROPERTIES[component.componentTypeId ?? ''] ?? [])
          delete stateProperties[property];
        for (const property of DISPLAY_ONLY_PROPERTIES[component.componentTypeId ?? ''] ?? [])
          delete stateProperties[property];
        delete stateProperties[ARDUINO_SOURCE_PROPERTY];
        if (Object.keys(stateProperties).length > 0) clone.stateProperties = stateProperties;
        else delete clone.stateProperties;
      }
      // Explicit finite U owns PSU voltage; its equal numeric value is only
      // the persisted alias. Keep legacy fallback and inconsistent aliases
      // structural, and never normalize values belonging to another device.
      const voltage = component.stateProperties?.voltageSetpointVolt;
      return component.componentTypeId === 'regulated-power-supply' &&
        typeof voltage === 'number' &&
        Number.isFinite(voltage) &&
        component.value === voltage
        ? { ...clone, value: 'regulated-power-supply-voltage-alias' }
        : clone;
    }),
  };
}

function sameCanonicalStructure(left: SchematicDocument, right: SchematicDocument): boolean {
  return (
    left === right ||
    JSON.stringify(stripTimedRuntimeInputs(left)) === JSON.stringify(stripTimedRuntimeInputs(right))
  );
}

function sameArduinoSources(left: SchematicDocument | null, right: SchematicDocument): boolean {
  return (
    left !== null &&
    left.components.length === right.components.length &&
    right.components.every(
      (component, index) =>
        component.id === left.components[index]?.id &&
        component.stateProperties?.[ARDUINO_SOURCE_PROPERTY] ===
          left.components[index]?.stateProperties?.[ARDUINO_SOURCE_PROPERTY],
    )
  );
}

function withEditorArduinoSources(
  canonical: SchematicDocument,
  editor: SchematicDocument,
): SchematicDocument {
  const editorById = new Map(editor.components.map((component) => [component.id, component]));
  return {
    ...canonical,
    components: canonical.components.map((component) => {
      const edited = editorById.get(component.id);
      if (!edited) return component;
      const previousSource = component.stateProperties?.[ARDUINO_SOURCE_PROPERTY];
      const nextSource = edited.stateProperties?.[ARDUINO_SOURCE_PROPERTY];
      if (previousSource === nextSource) return component;
      const stateProperties = { ...component.stateProperties };
      if (typeof nextSource === 'string') stateProperties[ARDUINO_SOURCE_PROPERTY] = nextSource;
      else delete stateProperties[ARDUINO_SOURCE_PROPERTY];
      return { ...component, stateProperties };
    }),
  };
}

function timedRuntimeEvents(
  previous: SchematicDocument,
  next: SchematicDocument,
  atMicroseconds: number,
): ElectronicsTimedInputEvent[] {
  const previousById = new Map(previous.components.map((component) => [component.id, component]));
  const events: ElectronicsTimedInputEvent[] = [];
  for (const component of next.components) {
    const before = previousById.get(component.id);
    if (!before) continue;
    if (component.state !== before.state && typeof component.state === 'boolean') {
      events.push({
        atMicroseconds,
        targetId: component.id,
        operation: 'state',
        payload: component.state,
      });
    }
    if (
      component.wiperPosition !== before.wiperPosition &&
      typeof component.wiperPosition === 'number' &&
      Number.isFinite(component.wiperPosition)
    ) {
      events.push({
        atMicroseconds,
        targetId: component.id,
        operation: 'wiperPosition',
        payload: component.wiperPosition,
      });
    }
    if (component.kind === 'photoresistor') {
      const illumination = photoresistorIllumination(component);
      if (illumination !== photoresistorIllumination(before)) {
        events.push({
          atMicroseconds,
          targetId: component.id,
          operation: 'illumination',
          payload: illumination,
        });
      }
    }
    for (const property of TIMED_STATE_PROPERTIES) {
      const value = component.stateProperties?.[property];
      if (
        value !== before.stateProperties?.[property] &&
        (property === 'motionDetected'
          ? typeof value === 'boolean'
          : typeof value === 'number' && Number.isFinite(value))
      ) {
        events.push({
          atMicroseconds,
          targetId: component.id,
          operation: property,
          payload: value,
        });
      }
    }
    for (const property of TIMED_CONTROL_PROPERTIES[component.componentTypeId ?? ''] ?? []) {
      // Materializing or removing an implicit default must preserve the trace.
      const fallback =
        property === 'echoAvailable'
          ? true
          : property === 'shaftLocked'
            ? false
            : property === 'outputLoadTorqueNewtonMeter'
              ? 0
              : undefined;
      const value = component.stateProperties?.[property] ?? fallback;
      const previousValue = before.stateProperties?.[property] ?? fallback;
      if (
        value !== previousValue &&
        (typeof value === 'boolean' ||
          typeof value === 'string' ||
          (typeof value === 'number' && Number.isFinite(value)))
      ) {
        events.push({
          atMicroseconds,
          targetId: component.id,
          operation: property,
          payload: value,
        });
      }
    }
  }
  return events;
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
  private wiperTravel: { receivedUs: number; direction: number } | undefined;
  private readonly lastButtonEdge = new Map<string, number>();
  private horizonOffsetMicroseconds = 0;
  private acknowledgedWake: ArduinoWake | null = null;
  private balancedWakeDeadline: number | null = null;
  private hostDemandRevision = 0;
  private preparedWake: {
    readonly id: string;
    readonly document: SchematicDocument;
    readonly state: ElectronicsTimedState;
    readonly horizon: number;
  } | null = null;
  private wakeReservation: { readonly token: object; readonly cancel: () => void } | null = null;
  private observationWindowMicroseconds = COMPLETE_OBSERVATION_WINDOW_MICROSECONDS;
  private firstPositiveObservation = false;
  private inFlight = false;
  private inFlightKind: 'preflight' | 'advance' | null = null;
  private paused = false;
  private resuming = false;
  private heldAdvance: {
    generationId: number;
    target: SimulationTarget;
    advance: SimulationTimedAdvancePayload;
    inputEventCount: number;
  } | null = null;
  private readonly serialPrograms = new Map<
    string,
    { fingerprint: string | undefined; revision: number }
  >();

  constructor(
    private readonly executor: ElectronicsSimulationWorkerExecutor = new ElectronicsSimulationWorkerClient(),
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
    if (this.inputTiming === 'pointer' && events.length) {
      const edges = events.filter(
        (e) =>
          e.operation === 'state' &&
          document.components.some((c) => c.id === e.targetId && c.kind === 'button'),
      );
      let at = eventAtMicroseconds;
      for (const edge of edges) {
        const last = this.lastButtonEdge.get(edge.targetId);
        if (last !== undefined) at = Math.max(at, last + BUTTON_LEVEL_MIN_US);
      }
      // Two edits during one Worker request can share a held presentation
      // clock. Keep the measured time at a change of direction so a sampled
      // input can see the turn. Leave half the observation for the return.
      const next = events.length === 1 ? events[0] : undefined;
      const previous = this.pendingInputEvents.at(-1);
      const prior = this.wiperTravel;
      this.wiperTravel = undefined;
      if (
        next?.operation === 'wiperPosition' &&
        typeof next.payload === 'number' &&
        !this.paused &&
        receivedUs !== undefined &&
        Number.isSafeInteger(receivedUs) &&
        receivedUs >= 0
      ) {
        const start =
          previousDocument.components.find((c) => c.id === next.targetId)?.wiperPosition ?? 0.5;
        const direction = Math.sign(next.payload - start);
        if (
          prior &&
          previous?.operation === 'wiperPosition' &&
          previous.targetId === next.targetId &&
          direction * prior.direction < 0 &&
          receivedUs > prior.receivedUs
        ) {
          const gap = Math.min(
            receivedUs - prior.receivedUs,
            Math.floor(this.observationWindowMicroseconds / 2),
          );
          const end =
            this.pendingInputEvents[0]!.atMicroseconds + this.observationWindowMicroseconds - 1;
          at = Math.max(at, Math.min(previous.atMicroseconds + gap, end));
        }
        this.wiperTravel = { receivedUs, direction };
      }
      // One document edit is one simultaneous group, including other inputs.
      if (at !== eventAtMicroseconds) events = events.map((e) => ({ ...e, atMicroseconds: at }));
      for (const edge of edges) this.lastButtonEdge.set(edge.targetId, at);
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
    const requestedHorizonMicroseconds = this.enqueueInputEvents(
      [{ atMicroseconds, targetId: componentId, operation: 'serialRx', payload: text }],
      canonicalHorizon,
    );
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
    this.wiperTravel = undefined;
    this.balancedWakeDeadline = null;
    this.releaseWakeReservation();
    this.latestTarget =
      this.canonicalDocument && !sameArduinoSources(this.dispatchedDocument, this.canonicalDocument)
        ? { requestedHorizonMicroseconds: this.committedHorizonMicroseconds }
        : null;
  }

  setPaused(paused: boolean, reanchor?: (committedMicroseconds: number) => void): void {
    this.paused = paused;
    if (paused) {
      this.wiperTravel = undefined;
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
    this.releaseWakeReservation();
    this.acknowledgedWake = null;
    this.balancedWakeDeadline = null;
    this.timedState = resetElectronicsTimedState();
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
    this.wiperTravel = undefined;
    this.lastButtonEdge.clear();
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
    for (const e of retimed) {
      if (e.operation === 'state' && this.lastButtonEdge.has(e.targetId))
        this.lastButtonEdge.set(e.targetId, e.atMicroseconds);
    }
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
        wake.dueMicroseconds - this.committedHorizonMicroseconds >
          this.observationWindowMicroseconds)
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
    const window = this.observationWindowMicroseconds;
    const gap = wake.dueMicroseconds - committed;
    const balanced = coalesceIdlePolls && this.shouldBalanceSleep(wake);
    // Reserve the physical wake, with just enough earlier refreshes to stay
    // within the normal observation window. Retain that plan for its last span.
    const due = balanced
      ? committed + Math.ceil(gap / Math.ceil(gap / window))
      : coalesceIdlePolls
        ? Math.min(wake.dueMicroseconds, committed + window)
        : wake.dueMicroseconds;
    // A delayed receipt can leave too little of the next poll for the Worker
    // to prepare the edge. Allow up to one poll of measured lag for private
    // preparation. The timer and admission still use the actual MCU deadline.
    const preparationLead = this.executor.prepareAdvance
      ? Math.min(ARDUINO_WAKE_RESERVATION_MICROSECONDS, Math.max(0, horizon - committed))
      : 0;
    if (
      (proactive &&
        !balanced &&
        (!coalesceIdlePolls ||
          due - horizon > ARDUINO_WAKE_RESERVATION_MICROSECONDS + preparationLead)) ||
      horizon >= due ||
      due > committed + window ||
      (!coalesceIdlePolls && due - horizon > ARDUINO_WAKE_RESERVATION_MICROSECONDS)
    )
      return false;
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

  private pump(trigger: 'ordinary' | 'reserved-wake' = 'ordinary'): void {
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
      )
        this.reserveArduinoWake(
          hostHorizon - this.horizonOffsetMicroseconds,
          generationId,
          ownsIdle,
          true,
        );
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
    // During a drag the previous timer tick can be stale at dispatch.
    // Refresh bounded demand without changing any input timestamp.
    const wiper =
      pendingTarget === this.inputTarget &&
      this.pendingInputEvents.every((e) => e.operation === 'wiperPosition') &&
      document.components.some((c) => c.kind === 'seven-segment') &&
      this.pendingInputEvents.at(-1);
    if (
      (pendingTarget === this.latestTarget || wiper) &&
      this.callbacks?.readHostHorizonMicroseconds
    ) {
      const host = this.callbacks.readHostHorizonMicroseconds();
      if (!isCurrent()) return;
      if (host === null || !Number.isSafeInteger(host) || host < 0) {
        if (!wiper) return;
      } else {
        const horizon = Math.max(0, host - this.horizonOffsetMicroseconds);
        const demand = wiper
          ? boundedInputObservationHorizon(wiper.atMicroseconds, horizon)
          : horizon;
        // A reserved wake replaces its earlier poll. Other demand accumulates.
        pendingTarget = {
          requestedHorizonMicroseconds:
            !wiper && trigger === 'reserved-wake'
              ? demand
              : Math.max(pendingTarget.requestedHorizonMicroseconds, demand),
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
                  ? Math.min(1000, this.observationWindowMicroseconds)
                  : this.observationWindowMicroseconds),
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
    void this.executor
      .advance(
        generationId,
        document,
        this.timedState,
        target.requestedHorizonMicroseconds,
        inputEvents,
        ...(admitted ? [admitted.id] : []),
      )
      .then((advance) => this.completeAdvance(generationId, target, advance, inputEvents.length))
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
    advance: SimulationTimedAdvancePayload,
    inputEventCount: number,
  ): void {
    if (generationId !== this.generationId) return;
    if (this.paused && target !== this.startupTarget) {
      this.heldAdvance = { generationId, target, advance, inputEventCount };
      return;
    }
    this.inFlight = false;
    this.inFlightKind = null;
    this.inFlightInputEventCount = 0;
    if (advance.executionStatus === 'fault') {
      this.fail(generationId, timedAdvanceFailure(advance));
      return;
    }
    if (
      advance.executionStatus === 'ready' &&
      target === this.startupTarget &&
      (advance.requestedHorizonMicroseconds !== 0 || advance.committedHorizonMicroseconds !== 0)
    ) {
      this.fail(
        generationId,
        new Error('Initial Electronics observation must be complete at zero.'),
      );
      return;
    }
    this.acceptedInputEventCount += inputEventCount;
    const previouslyCommitted = this.timedState.continuation?.committedHorizonMicroseconds ?? 0;
    this.timedState = advance.state;
    // UI-only identity from the accepted MCU state: source text or TX contents
    // cannot distinguish a reset with identical output from a retained stream.
    const fingerprints = new Map<string, string>();
    this.acknowledgedWake = null;
    try {
      const snapshot = JSON.parse(
        advance.state.continuation?.serializedState ?? '{}',
      ) as ArduinoWakeSnapshot;
      for (const board of snapshot.boards ?? [])
        if (typeof board.runtime?.programFingerprint === 'string')
          fingerprints.set(board.componentId, board.runtime.programFingerprint);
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
      // Only the editor schedules optical wakes. Read-only players drive
      // frames from RAF and expect a reply for every computation request.
      // Let the Worker validate the accepted zero checkpoint in parallel. A
      // one-microsecond lower bound stops before the first MCU instruction.
      // Only a later positive host reading can claim this preparation.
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
    if (isStartup && completedDocument !== null) {
      const pull = () => {
        const current = () =>
          generationId === this.generationId &&
          this.canonicalDocument === completedDocument &&
          this.startupTarget === null &&
          !this.inFlight;
        if (!current()) return false;
        const host = this.callbacks?.readHostHorizonMicroseconds?.();
        if (
          !current() ||
          typeof host !== 'number' ||
          !Number.isSafeInteger(host) ||
          host < this.horizonOffsetMicroseconds
        )
          return false;
        const horizon = host - this.horizonOffsetMicroseconds;
        const committed = this.timedState.continuation?.committedHorizonMicroseconds ?? 0;
        if (horizon <= committed) return horizon === committed;
        this.firstPositiveObservation = true;
        this.latestTarget = {
          requestedHorizonMicroseconds: Math.max(
            horizon,
            this.latestTarget?.requestedHorizonMicroseconds ?? 0,
          ),
        };
        this.pump();
        return false;
      };
      if (pull())
        queueMicrotask(() => {
          pull();
        });
    }
    this.publishInputBudget();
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
