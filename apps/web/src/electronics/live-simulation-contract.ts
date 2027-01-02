import type {
  ElectronicsArduinoSerialProjection,
  ElectronicsLedTemporalObservation,
  ElectronicsTimedInputEvent,
  ElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import type { SchematicDocument, SolveResult } from '../api';
import type { SimulationFailure } from './simulation-failure';
import type { LiveHostClock } from './worker-clock';
import type { SimulationClockDelivery } from './simulation-worker-protocol';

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
    liveClock?: boolean,
  ): Promise<SimulationClockDelivery>;
  suspendClock?(generationId: number): void;
  prepareAdvance?(
    generationId: number,
    document: SchematicDocument,
    state: ElectronicsTimedState,
    horizon: number,
  ): string | null;
  discardPreparedAdvance?(generationId: number, preparedRequestId: string): void;
  reviseUnclaimedWindows?(
    generationId: number,
    event?: ElectronicsTimedInputEvent,
    elapsed?: number,
  ): void;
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

export type DisplaySample = readonly [SolveResult, ElectronicsLedTemporalObservation];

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
