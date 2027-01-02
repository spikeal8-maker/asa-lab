import {
  createClockSensorObserver,
  createSleepingDriveProbe,
} from './arduino-clock-peripherals.js';
import { type ScanBank, sameScanDocument } from './passive-scan.js';
import { validInputValue, applyInput, sameInput } from './arduino-live-input.js';
import {
  admitClockRequest,
  checkClockProgram,
  arduinoPhysicsProfiles,
  internalBreadboardSolve,
  usesPassiveScan,
  originalOwnedProducers,
  originalRuntimeValidator,
} from './arduino-clock-admission.js';
import {
  PHYSICS_QUANTUM_US,
  cannotFailBeforeBarrier,
  integerTime,
  identicalPhysicalState,
  invalidClockThermalEpoch,
  invalidClockPhysicalCheckpoint,
  type ArduinoCircuitClockProfile,
} from './arduino-clock-physics.js';
import {
  advanceClockedArduinoRuntime,
  createScanInstructionStepper,
  arduinoLoopCode,
  arduinoRuntimeStateMatchesProgram,
  ownedArduinoRuntimeStateMatchesProgram,
  createOwnedClockedArduinoRuntime,
  type ArduinoRuntimeEvent,
  type ArduinoRuntimeState,
  type ArduinoToneState,
  type ArduinoTerminalVoltages,
  type ArduinoPinMode,
} from './arduino-program-runtime.js';
import type { analyseArduinoSourceSupport } from './arduino-capabilities.js';
import { observeArduinoInputs } from './arduino-adc-observation.js';
import { enqueueArduinoSerialRx } from './arduino-serial-runtime.js';
import {
  advanceArduinoServoWaveforms,
  advanceHeldServoLoop,
  arduinoServoNextDueMicroseconds,
} from './arduino-servo-runtime.js';
import {
  advanceArduinoTimedWaveform,
  arduinoWaveformNextDueMicroseconds,
  isArduinoTimedWaveformState,
} from './arduino-waveform-runtime.js';
import { arduinoSnapshotFromState, arduinoSourceFor, isArduinoUno } from './arduino-model.js';
import type { ElectronicsDocument, Terminal } from './document.js';
import { simulationInputDigest } from './simulation-input-digest.js';
import { createArduinoWaveformSchedule } from './models/l298n-pwm-model.js';
import { advanceThermalState, thermalProfileFor } from './models/thermal-transient-model.js';
import { clockedComponent, usesElectrothermalProfile } from './arduino-clock-profile.js';
import { electricalModelFor } from './model-registry.js';
import {
  createLedTemporalObservation,
  type LedElectricalObserver,
} from './led-temporal-observation.js';
import {
  compileCircuit,
  compileQualityTopology,
  transientNumbers,
  verifyCircuitQuality,
  createPrivatePassiveScanVerifier,
  verifyPassiveScanCurrents,
  createArduinoQualityTraversal,
  createArduinoCheckpointQuality,
  type SimulationQuality,
} from './simulation.js';
import {
  circuitTerminalNodes,
  prepareCircuitSolve,
  createPassiveScanReader,
  createArduinoOperatingPointReuse,
  createArduinoQualityLayoutOwner,
  createArduinoElectricalCheckpointSolver,
  solveCircuitWithHeldArduino,
  solveRcCircuitWithHeldArduino,
  solveRcCircuitWithHeldArduinoAndExternalShaft,
  TT_NATIVE_DRIVE_MAX_INTERVAL_US,
  type ArduinoElectricalTemplateOwner,
  type ComponentResult,
  type SolveResult,
  type ArduinoThermalEpoch,
} from './solver.js';
import { takeDriveAdvance } from './drive-advance.js';
import { resolveBrushedMotorProfileSelection } from './models/motor-assembly-registry.js';
import {
  createBrushedMotorExternalShaftState,
  type BrushedMotorExternalShaftResult,
  type BrushedMotorExternalShaftState,
} from './models/brushed-motor-transient-model.js';
import {
  isElectrolyticCapacitor,
  type CapacitorTransientState,
} from './models/capacitor-transient-model.js';
import {
  hcSr04DistanceMeters,
  hcSr04EchoAvailable,
  initialHcSr04RuntimeState,
  isHcSr04,
  isHcSr04RuntimeState,
  type HcSr04EnvironmentSample,
  type HcSr04RuntimeState,
} from './models/hc-sr04-runtime.js';
import {
  initialPingUltrasonicRuntimeState,
  isPingUltrasonic,
  isPingUltrasonicRuntimeState,
  pingUltrasonicDistanceMeters,
  type PingUltrasonicRuntimeState,
} from './models/ping-ultrasonic-runtime.js';
import {
  initialServoMotorRuntimeState,
  isServoMotor,
  isServoMotorRuntimeState,
  type ServoMotorRuntimeState,
} from './models/servo-runtime.js';

const MAX_PENDING_INPUTS = 1024;
// Space for the committed levels of up to 300 components (at most five
// independent controls each) and the engine's recent history. Bound the
// entire array even when a caller supplies a corrupt continuation cursor.
const MAX_INPUTS_WITH_CHECKPOINT = 2048 + MAX_PENDING_INPUTS;
const MAX_BOARDS = 8;
export interface ArduinoCircuitInputEvent {
  readonly atMicroseconds: number;
  readonly componentId: string;
  readonly property:
    | 'state'
    | 'wiperPosition'
    | 'illumination'
    | 'temperatureCelsius'
    | 'moisturePercent'
    | 'motionDetected'
    | 'distanceMeters'
    | 'echoAvailable'
    | 'serialRx'
    | 'voltageSetpointVolt'
    | 'currentLimitAmp'
    | 'outputEnabled'
    | 'waveform'
    | 'frequencyHz'
    | 'amplitudeVpp'
    | 'dcOffsetVolt'
    | 'voltsPerDivision'
    | 'timePerDivisionMs'
    | 'triggerLevelVolt'
    | 'displayEnabled'
    | 'measurementMode'
    | 'outputLoadTorqueNewtonMeter'
    | 'shaftLocked';
  readonly value: boolean | number | string;
}

export interface ArduinoCircuitClockState {
  readonly version: 1;
  readonly profile: ArduinoCircuitClockProfile;
  readonly documentDigest: string;
  readonly reachedMicroseconds: number;
  /** Ordered, append-only history. Array index is the stable event sequence. */
  readonly inputs: readonly ArduinoCircuitInputEvent[];
  readonly nextInputIndex: number;
  /** Committed physics at the last clock barrier, NOT a speculative UI-horizon sample. */
  readonly physicalState?: CapacitorTransientState;
  /** Constant-load thermal origins; observation tails never update these. */
  readonly thermalEpochs?: readonly ArduinoThermalEpoch[];
  readonly hcSr04?: readonly {
    readonly componentId: string;
    readonly runtime: HcSr04RuntimeState;
  }[];
  readonly pingUltrasonic?: readonly {
    readonly componentId: string;
    readonly runtime: PingUltrasonicRuntimeState;
  }[];
  readonly servoMotors?: readonly {
    readonly componentId: string;
    readonly runtime: ServoMotorRuntimeState;
  }[];
  readonly boards: readonly {
    readonly componentId: string;
    readonly loadedSource?: string | null;
    readonly runtime: ArduinoRuntimeState;
  }[];
}

export interface ArduinoCircuitClockDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly componentId?: string;
}

export interface ArduinoCircuitClockAdvance {
  readonly executionStatus: 'ready' | 'yielded' | 'fault';
  /** Null until the entire circuit reaches the requested horizon; also null on any fault. */
  readonly result: (SolveResult & { readonly quality: SimulationQuality }) | null;
  readonly state: ArduinoCircuitClockState | null;
  readonly events: readonly (ArduinoRuntimeEvent & { readonly componentId: string })[];
  readonly diagnostics: readonly ArduinoCircuitClockDiagnostic[];
}

export interface ArduinoCircuitHcSr04Barrier {
  readonly kind: 'query';
  readonly componentId: string;
  readonly atMicroseconds: number;
  readonly triggerHighSinceMicroseconds: number;
  readonly committedHorizonMicroseconds: number;
  readonly phase: 'pre-mcu' | 'post-gpio';
}

type HcSr04ClockSuspension =
  | ArduinoCircuitHcSr04Barrier
  | { readonly kind: 'working'; readonly committedHorizonMicroseconds: number };

export interface ArduinoCircuitShaftSample {
  readonly measuredAtMicroseconds: number;
  readonly angleRadian: number;
  readonly angularVelocityRadPerSecond: number;
}

interface ArduinoCircuitShaftBarrierBase {
  readonly componentId: string;
  readonly port: string;
  readonly axis: 'positive-output-shaft';
  readonly fromMicroseconds: number;
  readonly toMicroseconds: number;
  readonly committedHorizonMicroseconds: number;
}

export type ArduinoCircuitShaftBarrier = ArduinoCircuitShaftBarrierBase &
  (
    | { readonly kind: 'shaft-start' }
    | {
        readonly kind: 'shaft-interval';
        readonly leftShaft: ArduinoCircuitShaftSample;
        readonly winding: BrushedMotorExternalShaftResult;
        readonly windingVoltageVolt: number;
        readonly components: readonly ComponentResult[];
        readonly quality: SimulationQuality;
      }
  );

type ShaftClockCapability = Pick<ArduinoCircuitShaftBarrierBase, 'componentId' | 'port'> & {
  readonly onCheckpoint: (atMicroseconds: number) => void;
};
/** Private handshake between one owned generator and its dedicated Worker session. */
interface SleepingPhysicsState {
  waiting: boolean;
  actualHorizon?: number;
}
const sleepingPhysicsStates = new WeakMap<object, SleepingPhysicsState>();
export function createArduinoSleepingPhysicsPrefix() {
  const state: SleepingPhysicsState = { waiting: false };
  const permit = {
    waiting: () => state.waiting,
    grant: (horizon: number) => {
      if (!state.waiting || state.actualHorizon !== undefined || !integerTime(horizon))
        return false;
      state.actualHorizon = horizon;
      return true;
    },
  };
  sleepingPhysicsStates.set(permit, state);
  return permit;
}
export type ArduinoSleepingPhysicsPrefix = ReturnType<typeof createArduinoSleepingPhysicsPrefix>;
interface OwnedClockPause {
  readonly kind: 'owned-clock-pause';
  readonly checkpoint: () => ArduinoCircuitClockState;
}
type ClockSuspension = HcSr04ClockSuspension | ArduinoCircuitShaftBarrier | OwnedClockPause;
type ClockResponse = HcSr04EnvironmentSample | ArduinoCircuitShaftSample | undefined;

function validInputs(
  document: ElectronicsDocument,
  inputs: readonly ArduinoCircuitInputEvent[],
  committed: number,
): boolean {
  return (
    Array.isArray(inputs) &&
    inputs.length <= MAX_INPUTS_WITH_CHECKPOINT &&
    inputs.length - committed <= MAX_PENDING_INPUTS &&
    inputs.every((event, index) => {
      if (
        !event ||
        !integerTime(event.atMicroseconds) ||
        (index > 0 && event.atMicroseconds < inputs[index - 1]!.atMicroseconds)
      )
        return false;
      const component = document.components.find((entry) => entry.id === event.componentId);
      return component !== undefined && validInputValue(component, event);
    })
  );
}

/**
 * Opt-in DC/RC coupling, not the web/transient solver's default clock.
 * Advance physics with old GPIO/inputs to t; apply inputs, sample, execute due boards together.
 * Simultaneous boards see the same pre-instruction frame, never a peer's future.
 * The caller supplies the full input history (or omits it to keep the old history).
 */
interface ClockObservers {
  readonly observeLedState?: LedElectricalObserver;
  readonly observeRawDisplayState?: LedElectricalObserver;
  readonly invalidateRawDisplayState?: () => void;
  rawDisplayInitialObserved?: boolean;
}
interface PrivateScanBank extends ScanBank {
  readonly verifyCurrents: typeof verifyPassiveScanCurrents;
}

interface ClockPreparation {
  readonly standalone: boolean;
  readonly piezo: boolean;
  bank?: PrivateScanBank | undefined;
  layout?: RetainedLayout | undefined;
  readonly sourceSupport: Map<string, ReturnType<typeof analyseArduinoSourceSupport>>;
  activeDocument?: ElectronicsDocument;
  appliedInputs?: number;
  scanQuality?: WeakMap<SolveResult['nodes'], ReturnType<typeof verifyCircuitQuality>>;
  digest?: string;
  solveDocument?: ElectronicsDocument;
  solve?: ReturnType<typeof prepareCircuitSolve>;
  qualityDocument?: ElectronicsDocument;
  qualityCircuit?: ReturnType<typeof compileCircuit>;
  physicalState?: CapacitorTransientState;
  failureTime?: number;
  readonly operatingPoint: ReturnType<typeof createArduinoOperatingPointReuse>;
}
type OwnedClockRequest = {
  loopWindow?: number;
  readonly sleepingPrefix: SleepingPhysicsState | undefined;
  preparation?: ClockPreparation;
  readonly validatedDigest?: string;
  runtime?: ReturnType<typeof createOwnedClockedArduinoRuntime>;
  source?: string;
  continued: boolean;
  quality?: {
    readonly document: ElectronicsDocument;
    readonly circuit: ReturnType<typeof compileCircuit>;
    readonly layout: ReturnType<typeof createArduinoQualityLayoutOwner>;
    readonly traversal: ReturnType<typeof createArduinoQualityTraversal>;
  };
};

function clearOwnedQuality(ownership: OwnedClockRequest): void {
  ownership.quality?.traversal.dispose();
  ownership.quality?.layout.dispose();
  delete ownership.quality;
}
const ownedClockRequests = new WeakMap<ClockObservers, OwnedClockRequest>();

function matchesOwnedRuntime(
  owner: NonNullable<OwnedClockRequest['runtime']>,
  source: string,
  state: ArduinoRuntimeState,
): boolean {
  return arduinoRuntimeStateMatchesProgram === originalRuntimeValidator
    ? ownedArduinoRuntimeStateMatchesProgram(owner, source, state)
    : arduinoRuntimeStateMatchesProgram(source, state);
}

// One verified layout per live worker or in-process document. No global project cache.
type RetainedLayout = {
  readonly document: ElectronicsDocument;
  readonly digest: string;
  readonly compiled: ReturnType<typeof compileCircuit>;
  readonly bank?: PrivateScanBank;
  supportedSource?: string;
};
const retainedLayouts = new WeakMap<object, RetainedLayout>();

/** Package internal; constructed immediately after the engine's two original clones. */
export function createOwnedArduinoCircuitClockRequest(
  document: ElectronicsDocument,
  request: {
    readonly inputEvents?: readonly unknown[];
    readonly state?: { readonly continuation: { readonly serializedState: string } | null };
  },
  electricalTemplateOwner?: ArduinoElectricalTemplateOwner,
  sleepingPrefix?: ArduinoSleepingPhysicsPrefix,
  scanOwner?: object,
) {
  const { check, privateLayout, canRetainScan, takeCheckpoint } = admitClockRequest(
    document,
    request,
  );
  let validatedDigest: string | undefined;
  let layout: RetainedLayout | undefined;
  let topologySignature: string | undefined;
  return {
    check,
    takeCheckpoint,
    // Import a validated continuation without granting interpreter ownership.
    canImport: () => {
      check();
      return privateLayout() === 'mixed' || canRetainScan();
    },
    // Expose only the immutable signature from this request's validation.
    topologySignature: () => topologySignature,
    validateDigest: () => {
      const owner = scanOwner ?? electricalTemplateOwner ?? document;
      const reusable = canRetainScan() || privateLayout() === 'mixed';
      if (!reusable || !request.state?.continuation) retainedLayouts.delete(owner);
      const prior = retainedLayouts.get(owner);
      if (prior && !!prior.bank === canRetainScan() && sameScanDocument(document, prior.document)) {
        layout = prior;
        topologySignature = prior.compiled.topologySignature;
        validatedDigest = prior.digest;
        return prior.digest;
      }
      const compiled = compileCircuit(document);
      topologySignature = compiled.topologySignature;
      const digest = simulationInputDigest(document, 0);
      validatedDigest =
        check() || canRetainScan() || privateLayout() === 'mixed' ? digest : undefined;
      if (canRetainScan() || privateLayout() === 'mixed') {
        // A mixed circuit can retain its wiring, never a GPIO solution,
        // a quality verdict, an interpreter or peripheral state.
        const bank = canRetainScan()
          ? { points: new Map(), verifyCurrents: createPrivatePassiveScanVerifier() }
          : undefined;
        layout = {
          document: structuredClone(document),
          compiled,
          digest,
          ...(bank ? { bank } : {}),
        };
        retainedLayouts.set(owner, layout);
      }
      return digest;
    },
    create: (
      target: number,
      initial: ArduinoCircuitClockState | undefined,
      options: {
        readonly inputs: readonly ArduinoCircuitInputEvent[];
        readonly maxClockEvents?: number;
      },
      observeLedTemporal: boolean,
      observeSevenSegmentTemporal = false,
    ) =>
      createArduinoCircuitClockRequest(
        document,
        target,
        initial,
        options,
        observeLedTemporal,
        check,
        privateLayout,
        validatedDigest,
        observeSevenSegmentTemporal,
        electricalTemplateOwner,
        sleepingPrefix,
        canRetainScan() || privateLayout() === 'mixed' ? layout : undefined,
      ),
  };
}

function createArduinoCircuitClockRequest(
  document: ElectronicsDocument,
  target: number,
  initial: ArduinoCircuitClockState | undefined,
  options: {
    readonly inputs: readonly ArduinoCircuitInputEvent[];
    readonly maxClockEvents?: number;
  },
  observeLedTemporal: boolean,
  stillOwned: () => boolean,
  privateLayout: ReturnType<typeof admitClockRequest>['privateLayout'],
  validatedDigest?: string,
  observeSevenSegmentTemporal = false,
  electricalTemplateOwner?: ArduinoElectricalTemplateOwner,
  sleepingPrefix?: ArduinoSleepingPhysicsPrefix,
  layout?: RetainedLayout,
) {
  let collector =
    observeLedTemporal || observeSevenSegmentTemporal
      ? createLedTemporalObservation(
          document.components
            .filter((component) => observeLedTemporal && component.kind === 'led')
            .map((component) => component.id),
          initial?.reachedMicroseconds ?? 0,
          document.components
            .filter(
              (component) =>
                observeLedTemporal && isArduinoUno(component) && component.pinIds?.includes('d13'),
            )
            .map((component) => component.id),
          observeSevenSegmentTemporal
            ? document.components
                .filter((component) => component.kind === 'seven-segment')
                .map((component) => component.id)
            : [],
        )
      : null;
  // Observers follow the whole request even when model callbacks revoke solver reuse.
  let observers: ClockObservers | undefined = {
    ...(collector ? { observeLedState: collector.observe } : {}),
    ...(collector &&
    observeSevenSegmentTemporal &&
    document.components.some((component) => component.kind === 'seven-segment')
      ? {
          observeRawDisplayState: collector.observe,
          invalidateRawDisplayState: collector.invalidate,
        }
      : {}),
  };
  const ownership: OwnedClockRequest = {
    continued: false,
    sleepingPrefix: sleepingPrefix && sleepingPhysicsStates.get(sleepingPrefix),
    ...(validatedDigest === undefined ? {} : { validatedDigest }),
  };
  if (stillOwned() || privateLayout()) {
    ownership.preparation = {
      standalone: privateLayout() === 'breadboard',
      piezo: privateLayout() === 'piezo',
      sourceSupport: new Map(),
      bank: layout?.bank,
      layout,
      ...(layout ? { qualityCircuit: layout.compiled, qualityDocument: document } : {}),
      ...(validatedDigest !== undefined && layout ? { digest: validatedDigest } : {}),
      operatingPoint: createArduinoOperatingPointReuse(electricalTemplateOwner),
    };
    ownedClockRequests.set(observers, ownership);
  }
  let previous = initial;
  let suspended:
    | {
        readonly clock: ReturnType<typeof iterateArduinoCircuitClock>;
        readonly checkpoint: OwnedClockPause['checkpoint'];
      }
    | undefined;
  let data: { document: ElectronicsDocument; target: number; options: typeof options } | undefined =
    { document, target, options };
  let disposed = false;
  return {
    step(workerSlice?: { readonly canResume: () => boolean }) {
      if (disposed || !data || !observers) return undefined;
      const admitted = stillOwned();
      ownership.loopWindow =
        admitted &&
        workerSlice &&
        data.options.maxClockEvents === undefined &&
        !data.options.inputs.length
          ? PHYSICS_QUANTUM_US
          : 0;
      if (!admitted && !privateLayout()) {
        ownership.preparation?.operatingPoint.revokeTemplates();
        if (suspended) {
          previous = suspended.checkpoint();
          suspended.clock.return(undefined as never);
          suspended = undefined;
        }
        clearOwnedQuality(ownership);
        ownership.runtime?.dispose();
        ownership.runtime = null;
        ownedClockRequests.delete(observers);
        delete ownership.preparation;
      }
      const clock =
        suspended?.clock ??
        iterateArduinoCircuitClock(
          data.document,
          ownership.sleepingPrefix?.actualHorizon ?? data.target,
          previous,
          data.options,
          observers,
          undefined,
          undefined,
          admitted,
        );
      let next = clock.next();
      ownership.continued = true;
      // Worker resumes preserve checkpoints. Every new entry rechecks the producer.
      while (
        suspended &&
        workerSlice &&
        !next.done &&
        next.value.kind === 'owned-clock-pause' &&
        workerSlice.canResume()
      )
        next = clock.next();
      if (!next.done) {
        if (next.value.kind !== 'owned-clock-pause')
          throw new Error('Ordinary clock requested an external sample.');
        suspended = { clock, checkpoint: next.value.checkpoint };
        previous = undefined;
        return { advanced: null, ledTemporal: null };
      }
      suspended = undefined;
      const advanced = next.value;
      previous = advanced.state ?? undefined;
      if (electricalTemplateOwner && advanced.executionStatus !== 'yielded') {
        if (
          advanced.executionStatus === 'ready' &&
          advanced.result?.solved &&
          advanced.result.quality.passed &&
          advanced.diagnostics.length === 0 &&
          stillOwned()
        )
          ownership.preparation?.operatingPoint.retainTemplates();
        else ownership.preparation?.operatingPoint.revokeTemplates();
      }
      return {
        advanced,
        ledTemporal:
          advanced.executionStatus === 'ready' && advanced.state
            ? collector?.finish(advanced.state.reachedMicroseconds)
            : null,
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      suspended?.clock.return(undefined as never);
      suspended = undefined;
      clearOwnedQuality(ownership);
      ownership.runtime?.dispose();
      ownership.runtime = null;
      if (observers) ownedClockRequests.delete(observers);
      delete ownership.preparation;
      previous = undefined;
      observers = undefined;
      data = undefined;
      collector = null;
    },
  };
}
/** Borrowed-document adapter. Observing a frame does not authorize derived solver reuse. */
export function createArduinoCircuitClockExecutor(
  document: ElectronicsDocument,
  observeLedState?: LedElectricalObserver,
) {
  const observers = observeLedState ? { observeLedState } : undefined;
  return (
    horizon: number,
    previous?: ArduinoCircuitClockState,
    options: {
      readonly inputs?: readonly ArduinoCircuitInputEvent[];
      readonly maxClockEvents?: number;
    } = {},
  ) => advanceArduinoCircuitClock(document, horizon, previous, options, observers);
}

export function advanceArduinoCircuitClock(
  document: ElectronicsDocument,
  targetMicroseconds: number,
  previous?: ArduinoCircuitClockState,
  options: {
    readonly inputs?: readonly ArduinoCircuitInputEvent[];
    readonly maxClockEvents?: number;
  } = {},
  observers?: ClockObservers,
): ArduinoCircuitClockAdvance {
  const clock = iterateArduinoCircuitClock(
    document,
    targetMicroseconds,
    previous,
    options,
    observers,
  );
  const final = clock.next();
  if (final.done) return final.value;
  clock.return(undefined as never);
  throw new Error('Synchronous Arduino clock unexpectedly suspended.');
}

/** TEST_ONLY. Owns an uninterrupted fresh clock with one selected HC-SR04. */
export function createArduinoCircuitHcSr04TestClock(
  document: ElectronicsDocument,
  targetMicroseconds: number,
  options: {
    readonly inputs: readonly ArduinoCircuitInputEvent[];
    readonly maxClockEvents?: number;
  },
  queryComponentId: string,
) {
  return iterateArduinoCircuitClock(
    document,
    targetMicroseconds,
    undefined,
    options,
    undefined,
    queryComponentId,
  ) as Generator<
    HcSr04ClockSuspension,
    ArduinoCircuitClockAdvance,
    HcSr04EnvironmentSample | undefined
  >;
}

/** TEST_ONLY. The canonical scheduler owns the entire coupled test clock. */
export function createArduinoCircuitShaftTestClock(
  document: ElectronicsDocument,
  targetMicroseconds: number,
  options: {
    readonly inputs: readonly ArduinoCircuitInputEvent[];
    readonly maxClockEvents?: number;
  },
  shaftPort: ShaftClockCapability,
) {
  return iterateArduinoCircuitClock(
    document,
    targetMicroseconds,
    undefined,
    options,
    undefined,
    undefined,
    shaftPort,
  ) as Generator<
    Exclude<ClockSuspension, ArduinoCircuitHcSr04Barrier | OwnedClockPause>,
    ArduinoCircuitClockAdvance,
    ArduinoCircuitShaftSample | undefined
  >;
}

function* iterateArduinoCircuitClock(
  document: ElectronicsDocument,
  targetMicroseconds: number,
  previous: ArduinoCircuitClockState | undefined,
  options: {
    readonly inputs?: readonly ArduinoCircuitInputEvent[];
    readonly maxClockEvents?: number;
  },
  observers: ClockObservers | undefined,
  queryComponentId?: string,
  shaftPort?: ShaftClockCapability,
  retainOwnedClock = false,
): Generator<ClockSuspension, ArduinoCircuitClockAdvance, ClockResponse> {
  const request = observers ? ownedClockRequests.get(observers) : undefined;
  const ownedPreparation = request?.preparation;
  const ownership = retainOwnedClock ? request : undefined;
  const fault = (code: string, message: string): ArduinoCircuitClockAdvance => ({
    executionStatus: 'fault',
    result: null,
    state: null,
    events: [],
    diagnostics: [{ code, message }],
  });
  if (!integerTime(targetMicroseconds))
    return fault(
      'clock_range_exceeded',
      'Горизонт должен быть целым числом микросекунд в диапазоне 0…2^50−1001.',
    );
  const budget = options.maxClockEvents ?? 256;
  if (!Number.isInteger(budget) || budget < 1 || budget > 1024)
    return fault('invalid_clock_budget', 'Квант общего scheduler: от 1 до 1024 отметок времени.');
  const { eventPhysics, sleepingButtonPhysics } = arduinoPhysicsProfiles(document);
  const profile = eventPhysics
    ? 'electrothermal-events-v2'
    : usesElectrothermalProfile(document)
      ? 'electrothermal-v1'
      : document.components.some(isElectrolyticCapacitor)
        ? 'rc-inputs-v2'
        : 'dc-inputs-v1';
  const hasPhysics = profile !== 'dc-inputs-v1';
  const hasTimedPeripheral = document.components.some(
    (component) =>
      component.componentTypeId === 'signal-generator' ||
      component.componentTypeId === 'l298n-motor-driver' ||
      electricalModelFor(component).id === 'piezo-transducer',
  );
  const unsupported = document.components.find((component) => !clockedComponent(component));
  if (unsupported)
    return fault(
      'clocked_profile_unsupported',
      `${unsupported.id}: общий DC/RC clock ещё не поддерживает временное сопряжение этого компонента.`,
    );
  const boards = document.components
    .filter(isArduinoUno)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let winding: BrushedMotorExternalShaftState | undefined;
  if (shaftPort) {
    const motors = document.components.filter(
      (component) => electricalModelFor(component).id === 'dc-motor',
    );
    const motor = motors[0];
    const selection = motor && resolveBrushedMotorProfileSelection(motor);
    if (
      boards.length !== 1 ||
      motors.length !== 1 ||
      motor?.id !== shaftPort.componentId ||
      !selection?.ok ||
      selection.profile.profileId !== 'adafruit-3777-tt-48to1' ||
      document.components.some(isElectrolyticCapacitor)
    )
      return fault(
        'invalid_tt_shaft_scope',
        'The selected circuit needs one Uno, one 48:1 TT and no capacitors.',
      );
    winding = createBrushedMotorExternalShaftState(shaftPort.componentId, selection.profile);
  }
  const hcSr04Components = document.components
    .filter(isHcSr04)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (
    queryComponentId !== undefined &&
    (boards.length !== 1 ||
      hcSr04Components.length !== 1 ||
      hcSr04Components[0]?.id !== queryComponentId)
  )
    return fault(
      'invalid_hc_sr04_query_scope',
      'The test requires one Uno and the selected HC-SR04.',
    );
  const pingUltrasonicComponents = document.components
    .filter(isPingUltrasonic)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const servoComponents = document.components
    .filter(isServoMotor)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const invalidHcSr04 = hcSr04Components.find(
    (component) => hcSr04DistanceMeters(component) === null,
  );
  if (invalidHcSr04)
    return fault(
      'invalid_hc_sr04_distance',
      `${invalidHcSr04.id}: distanceMeters должен быть 0.02…4.00 м.`,
    );
  const invalidHcSr04Echo = hcSr04Components.find(
    (component) => hcSr04EchoAvailable(component) === null,
  );
  if (invalidHcSr04Echo)
    return fault(
      'invalid_hc_sr04_echo_available',
      `${invalidHcSr04Echo.id}: echoAvailable должен быть логическим значением.`,
    );
  const invalidPingUltrasonic = pingUltrasonicComponents.find(
    (component) => pingUltrasonicDistanceMeters(component) === null,
  );
  if (invalidPingUltrasonic)
    return fault(
      'invalid_ping_ultrasonic_distance',
      `${invalidPingUltrasonic.id}: distanceMeters должен быть 0.02…3.00 м.`,
    );
  if (boards.length > MAX_BOARDS)
    return fault('invalid_board_count', 'Профиль поддерживает не более 8 плат Arduino.');
  let digest: string;
  try {
    digest =
      ownedPreparation?.digest ?? ownership?.validatedDigest ?? simulationInputDigest(document, 0);
    if (ownedPreparation) ownedPreparation.digest = digest;
  } catch {
    return fault('invalid_document', 'Электрический документ содержит некорректные значения.');
  }
  const inputs = options.inputs ?? previous?.inputs ?? [];
  // The complete prefix and its time boundary are verified below before
  // applying inputs. Only unapplied events occupy the pending queue.
  const committedInputs =
    previous && Number.isSafeInteger(previous.nextInputIndex) ? previous.nextInputIndex : 0;
  if (!validInputs(document, inputs, committedInputs))
    return fault(
      'invalid_input_history',
      'Проверьте порядок и значения входных событий. В очереди может быть не более 1024 необработанных событий.',
    );
  const compileDiagnostics = new Map<string, ArduinoCircuitClockDiagnostic>();
  for (const board of boards) {
    const diagnostic = checkClockProgram(
      arduinoSourceFor(board),
      MAX_BOARDS,
      ownedPreparation?.sourceSupport,
      ownedPreparation?.layout,
    );
    if (!diagnostic) continue;
    if (!diagnostic.local) return fault(diagnostic.code, `${board.id}: ${diagnostic.message}`);
    compileDiagnostics.set(board.id, {
      code: diagnostic.code,
      message: `${board.id}: ${diagnostic.message}`,
      componentId: board.id,
    });
  }
  const editorSources = new Map(
    boards.map((board) => [board.id, arduinoSourceFor(board)] as const),
  );
  const previousLoadedSources = new Map<string, string | null>();
  for (const [index, board] of boards.entries()) {
    const entry = previous?.boards[index];
    if (!entry || entry.componentId !== board.id) continue;
    if (typeof entry.loadedSource === 'string') {
      if (arduinoRuntimeStateMatchesProgram(entry.loadedSource, entry.runtime))
        previousLoadedSources.set(board.id, entry.loadedSource);
      continue;
    }
    if (entry.loadedSource === null) {
      if (arduinoRuntimeStateMatchesProgram('', entry.runtime))
        previousLoadedSources.set(board.id, null);
      continue;
    }
    const editorSource = editorSources.get(board.id)!;
    if (
      !compileDiagnostics.has(board.id) &&
      arduinoRuntimeStateMatchesProgram(editorSource, entry.runtime)
    ) {
      previousLoadedSources.set(board.id, editorSource);
      continue;
    }
    if (arduinoRuntimeStateMatchesProgram('', entry.runtime))
      previousLoadedSources.set(board.id, null);
  }
  const executionSources = new Map<string, string>();
  for (const board of boards) {
    const editorSource = editorSources.get(board.id)!;
    if (!compileDiagnostics.has(board.id)) {
      executionSources.set(board.id, editorSource);
      continue;
    }
    const lastGood = previousLoadedSources.get(board.id);
    if (typeof lastGood === 'string') executionSources.set(board.id, lastGood);
  }
  const runnableBoards = boards.filter((board) => executionSources.has(board.id));
  if (shaftPort && runnableBoards.length !== 1)
    return fault('invalid_tt_shaft_scope', 'The native TT test requires one runnable Uno program.');
  const pendingProgramLoads = new Set(
    previous
      ? runnableBoards
          .filter(
            (board) =>
              !compileDiagnostics.has(board.id) &&
              previousLoadedSources.get(board.id) !== executionSources.get(board.id),
          )
          .map((board) => board.id)
      : [],
  );
  const emptyRuntime = advanceClockedArduinoRuntime('', {}, 0, undefined, undefined, {
    instructionBudget: 1,
  }).state;
  const resetRuntimeAt = (timeMicroseconds: number): ArduinoRuntimeState => ({
    ...emptyRuntime,
    virtualTimeMs: timeMicroseconds / 1000,
    resumeAtMs: (timeMicroseconds + 1) / 1000,
    loopStartedAtMs: timeMicroseconds / 1000,
  });
  const coldState = resetRuntimeAt(0);
  const previousHcSr04 = previous?.hcSr04 ?? [];
  const previousPingUltrasonic = previous?.pingUltrasonic ?? [];
  const previousServoMotors = previous?.servoMotors ?? [];
  if (previous) {
    if (
      previous.version !== 1 ||
      previous.profile !== profile ||
      previous.documentDigest !== digest ||
      (eventPhysics
        ? !Array.isArray(previous.thermalEpochs) ||
          previous.thermalEpochs.length !== (previous.physicalState?.thermal.length ?? 0) ||
          previous.thermalEpochs.some((epoch, index) =>
            invalidClockThermalEpoch(
              epoch,
              previous.physicalState?.thermal[index]?.componentId,
              previous.reachedMicroseconds,
            ),
          )
        : previous.thermalEpochs !== undefined) ||
      !integerTime(previous.reachedMicroseconds) ||
      previous.reachedMicroseconds > targetMicroseconds ||
      invalidClockPhysicalCheckpoint(
        document,
        profile,
        previous.reachedMicroseconds,
        previous.physicalState,
      ) ||
      !validInputs(document, previous.inputs, committedInputs) ||
      !Number.isInteger(previous.nextInputIndex) ||
      previous.nextInputIndex < 0 ||
      previous.nextInputIndex > previous.inputs.length ||
      previous.inputs.some(
        (event, index) =>
          index < previous.nextInputIndex !== event.atMicroseconds <= previous.reachedMicroseconds,
      ) ||
      !Array.isArray(previous.boards) ||
      previous.boards.length !== boards.length ||
      previousHcSr04.length !== hcSr04Components.length ||
      previousHcSr04.some(
        (entry, index) =>
          entry.componentId !== hcSr04Components[index]?.id || !isHcSr04RuntimeState(entry.runtime),
      ) ||
      previousPingUltrasonic.length !== pingUltrasonicComponents.length ||
      previousPingUltrasonic.some(
        (entry, index) =>
          entry.componentId !== pingUltrasonicComponents[index]?.id ||
          !isPingUltrasonicRuntimeState(entry.runtime),
      ) ||
      previousServoMotors.length !== servoComponents.length ||
      previousServoMotors.some(
        (entry, index) =>
          entry.componentId !== servoComponents[index]?.id ||
          !isServoMotorRuntimeState(entry.runtime) ||
          (entry.runtime.travel?.atMicroseconds ?? 0) > previous.reachedMicroseconds ||
          (entry.runtime.signalHighStartedAtMicroseconds ?? 0) > previous.reachedMicroseconds,
      ) ||
      previous.boards.some((entry, index) => {
        const board = boards[index]!;
        const loadedSource = previousLoadedSources.get(board.id);
        // The sole private board entered previousLoadedSources only after
        // the original validator accepted this exact runtime and sketch.
        const checkedHere =
          ownedPreparation?.layout &&
          boards.length === 1 &&
          arduinoRuntimeStateMatchesProgram === originalRuntimeValidator;
        return (
          !entry ||
          entry.componentId !== board.id ||
          loadedSource === undefined ||
          (!checkedHere &&
            !(ownership?.continued && ownership.runtime && ownership.source === loadedSource) &&
            !arduinoRuntimeStateMatchesProgram(loadedSource ?? '', entry.runtime)) ||
          entry.runtime.clockProfile !== 'instruction-us-v1' ||
          entry.runtime.faults.length > 0 ||
          (loadedSource === null &&
            (Object.keys(entry.runtime.pinModes).length > 0 ||
              Object.keys(entry.runtime.outputVoltages).length > 0 ||
              entry.runtime.eventQueue.length > 0)) ||
          entry.runtime.virtualTimeMs > previous.reachedMicroseconds / 1000 ||
          entry.runtime.resumeAtMs <= previous.reachedMicroseconds / 1000
        );
      })
    ) {
      return fault(
        'invalid_clock_continuation',
        'Продолжение не соответствует схеме, программе или достигнутому времени. Нужен Reset.',
      );
    }
    if (
      inputs.length < previous.inputs.length ||
      previous.inputs.some((event, index) => !sameInput(event, inputs[index]!)) ||
      inputs
        .slice(previous.inputs.length)
        .some((event) => event.atMicroseconds <= previous.reachedMicroseconds)
    ) {
      return fault(
        'retroactive_input',
        'Нельзя менять прошлое входов. Добавьте событие после достигнутого времени или выполните Reset.',
      );
    }
  }
  let activeDocument: ElectronicsDocument = {
    ...document,
    components: document.components
      .map((component) => {
        if (!compileDiagnostics.has(component.id)) return component;
        return {
          ...component,
          stateProperties: {
            ...component.stateProperties,
            arduinoSource: executionSources.get(component.id) ?? '',
          },
        };
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    connections: [...document.connections].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
  let nextInputIndex = previous?.nextInputIndex ?? 0;
  // Only an internally resumed batch of this immutable request may reuse
  // its applied prefix. New requests (including JSON restores) replay it.
  if (
    ownedPreparation?.activeDocument &&
    compileDiagnostics.size === 0 &&
    ownedPreparation.appliedInputs === nextInputIndex
  ) {
    activeDocument = ownedPreparation.activeDocument;
  } else {
    const committedInputs = inputs.slice(0, nextInputIndex);
    if (
      ownedPreparation &&
      nextInputIndex > 1 &&
      !ownedPreparation.bank &&
      compileDiagnostics.size === 0
    ) {
      // Only replay already committed property assignments. Maintain first
      // insertion order for stateProperties, last value per independent key.
      // Serial bytes are in the restored board, never enqueue them twice.
      const last = new Map<string, ArduinoCircuitInputEvent>();
      for (const event of committedInputs) {
        if (event.property !== 'serialRx')
          last.set(event.property + ':' + event.componentId, event);
      }
      for (const event of last.values()) activeDocument = applyInput(activeDocument, event);
    } else if (
      ownedPreparation?.bank &&
      nextInputIndex > 1 &&
      committedInputs.every((e) => e.property === 'state' || e.property === 'wiperPosition')
    ) {
      // A restored passive scan already committed the physics of this prefix.
      // Each validated potentiometer or switch has just one level. Rebuild
      // those levels once, keeping the entire ordered input log for replay.
      const levels = new Map<string, ArduinoCircuitInputEvent>();
      for (const event of committedInputs) levels.set(event.componentId, event);
      for (const event of levels.values()) activeDocument = applyInput(activeDocument, event);
    } else {
      for (const event of committedInputs) activeDocument = applyInput(activeDocument, event);
    }
  }
  const states = new Map(
    previous?.boards.map((entry) => [entry.componentId, entry.runtime] as const),
  );
  const loadedSources = new Map(previousLoadedSources);
  const hcSr04States = new Map(
    hcSr04Components.map(
      (component, index) =>
        [component.id, previousHcSr04[index]?.runtime ?? initialHcSr04RuntimeState()] as const,
    ),
  );
  const pingUltrasonicStates = new Map(
    pingUltrasonicComponents.map(
      (component, index) =>
        [
          component.id,
          previousPingUltrasonic[index]?.runtime ?? initialPingUltrasonicRuntimeState(),
        ] as const,
    ),
  );
  const servoStates = new Map(
    servoComponents.map(
      (component, index) =>
        [
          component.id,
          previousServoMotors[index]?.runtime ?? initialServoMotorRuntimeState(),
        ] as const,
    ),
  );
  for (const board of boards) {
    if (!executionSources.has(board.id) && !states.has(board.id)) {
      states.set(board.id, coldState);
      loadedSources.set(board.id, null);
    }
  }
  let reachedMicroseconds = previous?.reachedMicroseconds ?? -1;
  let closedHorizonMicroseconds = 0;
  let physicalState = previous?.physicalState;
  const thermalEpochs = new Map(
    (previous?.thermalEpochs ?? []).map((epoch) => [epoch.componentId, epoch]),
  );
  const events: (ArduinoRuntimeEvent & { readonly componentId: string })[] = [];
  let cachedFrame: NonNullable<ArduinoCircuitClockAdvance['result']> | undefined;
  let cachedFrameTime = -1;
  // The private runtime publishes a new state on change. Reuse validation
  // only while this generator owns the uninterrupted synchronous batch.
  let validatedOwner: NonNullable<OwnedClockRequest['runtime']> | undefined;
  let validatedState: ArduinoRuntimeState | undefined;
  let validatedSource: string | undefined;
  const snapshots = () =>
    new Map(
      boards.map((board) => {
        const state = states.get(board.id) ?? coldState;
        const owner = ownership?.runtime;
        if (owner) {
          const source = loadedSources.get(board.id) ?? '';
          const original = arduinoRuntimeStateMatchesProgram === originalRuntimeValidator;
          if (
            !original ||
            owner !== validatedOwner ||
            state !== validatedState ||
            source !== validatedSource
          ) {
            if (!matchesOwnedRuntime(owner, source, state))
              throw new Error('Invalid private Arduino state at electrical boundary.');
            validatedOwner = original ? owner : undefined;
            validatedState = state;
            validatedSource = source;
          }
        }
        // Every physical and quality consumer still receives a fresh detached view.
        return [board.id, arduinoSnapshotFromState(state)] as const;
      }),
    );
  let qualityDocument = ownedPreparation?.qualityDocument;
  let qualityCircuit = ownedPreparation?.qualityCircuit;
  const standalone = ownedPreparation?.standalone === true;
  // Lamp resistance changes after thermal integration. Keep the new operating
  // point and its independent quality check even with no inputs or controller.
  const { usesPwm, usesInterrupts, trackSquareWave, nextToneTime, nextPwmTime } =
    createArduinoWaveformSchedule(
      document,
      executionSources,
      states,
      runnableBoards,
      () => activeDocument,
      () => reachedMicroseconds,
    );
  const hasTimeDependentObservation = hasTimedPeripheral || usesPwm;
  const fixedLoad = standalone && !document.components.some((c) => c.kind === 'lamp');
  // Only the private scan can return the same node array on a second
  // solve. It belongs to exactly one solved GPIO and transistor state. Reuse
  // its KCL and power check, never the clock or heat values.
  const scanQuality =
    ownedPreparation && !standalone && !usesPwm && usesPassiveScan(document)
      ? (ownedPreparation.scanQuality ??= new WeakMap<
          SolveResult['nodes'],
          ReturnType<typeof verifyCircuitQuality>
        >())
      : undefined;
  const withQuality = (
    frame: SolveResult,
    time: number,
    l298nPwmSampleTimeMs?: number,
  ): NonNullable<ArduinoCircuitClockAdvance['result']> => {
    const qualityOptions = { simulationTimeMs: time / 1000, l298nPwmSampleTimeMs };
    if (!ownedPreparation)
      return {
        ...frame,
        quality: verifyCircuitQuality(
          activeDocument,
          compileQualityTopology(activeDocument),
          frame,
          qualityOptions,
        ),
      };
    // Inputs admitted for retained layouts cannot change the netlist.
    // The current frame is still verified against its own active component values.
    if ((!ownedPreparation.layout && qualityDocument !== activeDocument) || !qualityCircuit) {
      if (ownership) clearOwnedQuality(ownership);
      qualityCircuit = compileCircuit(activeDocument);
      qualityDocument = activeDocument;
      ownedPreparation.qualityDocument = activeDocument;
      ownedPreparation.qualityCircuit = qualityCircuit;
    }
    if (
      ownership?.runtime &&
      ownership.source === executionSources.get(boards[0]!.id) &&
      (!ownership.quality ||
        ownership.quality.document !== activeDocument ||
        ownership.quality.circuit !== qualityCircuit)
    ) {
      clearOwnedQuality(ownership);
      const layout = createArduinoQualityLayoutOwner(ownedPreparation.operatingPoint, {
        document: activeDocument,
        compiled: qualityCircuit,
      });
      ownership.quality = {
        document: activeDocument,
        circuit: qualityCircuit,
        layout,
        traversal: createArduinoQualityTraversal(activeDocument, qualityCircuit, layout.owner),
      };
    }
    if (
      scanQuality &&
      frame.solved &&
      frame.transientState?.thermal.every((t) => t.failureMode !== 'open')
    ) {
      const known = scanQuality.get(frame.nodes);
      if (known && transientNumbers(frame).every(Number.isFinite))
        return { ...frame, quality: known };
      const quality = verifyCircuitQuality(activeDocument, qualityCircuit, frame, qualityOptions);
      if (quality.passed) {
        scanQuality.set(frame.nodes, quality);
        const current = solvePreparation?.(activeDocument);
        const receipt = current?.receipts.get(frame.nodes);
        if (receipt && current?.projection) current.projection.retain(receipt.key, receipt.point);
      }
      return { ...frame, quality };
    }
    return {
      ...frame,
      quality: ownership?.quality
        ? ownership.quality.traversal.verify(frame, qualityOptions)
        : verifyCircuitQuality(activeDocument, qualityCircuit, frame, qualityOptions),
    };
  };
  let internalSolve: typeof solvePreparation;
  let solveDocument = ownedPreparation?.solveDocument;
  let solvePreparation = ownedPreparation?.solve;
  const preparation = () => {
    if (!ownedPreparation) return undefined;
    if (solveDocument !== activeDocument || !solvePreparation) {
      internalSolve = undefined;
      // Reuse only routing. Changed controls still rebuild the numerical stamps.
      solvePreparation = ownedPreparation.layout
        ? prepareCircuitSolve(
            activeDocument,
            !!ownedPreparation.bank,
            ownedPreparation.bank,
            qualityCircuit?.netlist,
          )
        : prepareCircuitSolve(activeDocument, !standalone && usesPassiveScan(activeDocument));
      solveDocument = activeDocument;
      ownedPreparation.solveDocument = activeDocument;
      ownedPreparation.solve = solvePreparation;
    }
    return solvePreparation;
  };
  const operatingPointReuse = ownedPreparation?.operatingPoint;
  const passiveReader =
    scanQuality && profile === 'electrothermal-v1' ? createPassiveScanReader() : undefined;
  const verifyScan = ownedPreparation?.bank?.verifyCurrents ?? verifyPassiveScanCurrents;
  const passiveSample = (time: number) => {
    if (!passiveReader || !scanQuality || !physicalState || solveDocument !== activeDocument)
      return undefined;
    return passiveReader(
      solvePreparation?.(activeDocument),
      boards.length === 1 ? states.get(boards[0]!.id) : undefined,
      scanQuality,
      physicalState,
      time / 1000,
      (components, runtime) =>
        !!qualityCircuit &&
        !!physicalState &&
        verifyScan(
          activeDocument,
          qualityCircuit,
          {
            components,
            transientState: physicalState,
            controllerState: {
              version: 1,
              simulationTimeMs: time / 1000,
              boards: [{ componentId: boards[0]!.id, runtime }],
            },
          },
          { simulationTimeMs: time / 1000 },
          ownedPreparation?.bank?.wiring,
        ).passed,
    );
  };
  if (
    !ownership ||
    !eventPhysics ||
    inputs.length !== 0 ||
    compileDiagnostics.size !== 0 ||
    pendingProgramLoads.size !== 0 ||
    !executionSources.get(runnableBoards[0]?.id ?? '')?.trim()
  )
    operatingPointReuse?.revokeTemplates();
  const adcInputs = (
    boardId: string,
    time: number,
    voltages: ArduinoTerminalVoltages,
    ownModes?: ReadonlyMap<string, ArduinoPinMode>,
  ) =>
    observeArduinoInputs(
      voltages,
      activeDocument,
      preparation()?.(activeDocument)?.terminalNodes ?? circuitTerminalNodes(activeDocument),
      boardId,
      time,
      (id, pin) => (id === boardId && ownModes ? ownModes.get(pin) : states.get(id)?.pinModes[pin]),
    );
  // Every physical step still stamps the full netlist. Only the public horizon
  // needs a voltage label for each electrically identical breadboard hole.
  const compactScan =
    scanQuality &&
    ownedPreparation?.bank &&
    document.components.some((c) => c.kind === 'breadboard');
  const physicsPreparation = (time: number) => {
    const solve = preparation();
    if (!solve || time >= targetMicroseconds) return solve;
    if (internalSolve) return internalSolve;
    if (!standalone && !(compactScan && solve(activeDocument)?.projection)) return solve;
    return (internalSolve = internalBreadboardSolve(solve));
  };
  const advancePhysics = (time: number) => {
    // Previous GPIO/PWM is held over this interval. The subsequent zero-time
    // sample observes the new timer level at the same causal boundary.
    const heldPwmTime =
      usesPwm || trackSquareWave ? (physicalState?.simulationTimeMs ?? 0) : undefined;
    return withQuality(
      solveRcCircuitWithHeldArduino(
        activeDocument,
        time / 1000,
        snapshots(),
        physicalState,
        hcSr04States,
        pingUltrasonicStates,
        servoStates,
        physicsPreparation(time),
        operatingPointReuse,
        eventPhysics ? thermalEpochs : undefined,
        undefined,
        heldPwmTime,
      ),
      time,
      heldPwmTime,
    );
  };
  let shaft: ArduinoCircuitShaftSample | undefined;
  const solveShaftFrame = (time: number) => {
    if (!winding || !shaft || shaft.measuredAtMicroseconds !== winding.atMicroseconds)
      throw new Error('TT shaft and electrical state are not at the same time.');
    const heldPwmTime =
      (usesPwm || trackSquareWave) && time > winding.atMicroseconds
        ? winding.atMicroseconds / 1000
        : undefined;
    const solved = solveRcCircuitWithHeldArduinoAndExternalShaft(
      {
        winding,
        toMicroseconds: time,
        angularVelocityRadPerSecond: shaft.angularVelocityRadPerSecond,
      },
      activeDocument,
      snapshots(),
      physicalState,
      hcSr04States,
      pingUltrasonicStates,
      servoStates,
      preparation(),
      heldPwmTime,
    );
    return { frame: withQuality(solved.frame, time, heldPwmTime), accepted: solved.accepted };
  };
  const sample = (time: number): NonNullable<ArduinoCircuitClockAdvance['result']> => {
    // Generator output and passive piezo edge-age recognition depend on the
    // observation horizon even when no runtime output or physical state changes.
    if (
      cachedFrame &&
      (cachedFrameTime === time || (profile === 'dc-inputs-v1' && !hasTimeDependentObservation))
    )
      return cachedFrame;
    if (winding) {
      if (time !== winding.atMicroseconds)
        throw new Error('Cannot observe an unconfirmed TT interval.');
      const { frame } = solveShaftFrame(time);
      if (frame.solved && frame.quality.passed) physicalState = frame.transientState;
      cachedFrame = frame;
    } else if (hasPhysics) {
      // A horizon between canonical events may be observed but never committed:
      // otherwise UI frame rate would change adaptive integration and later ADC reads.
      const advanced = advancePhysics(time);
      if (!advanced.solved || !advanced.quality.passed) return advanced;
      // The follow-up still runs whenever integration or a zero-duration settle changed
      // any physical input. Otherwise it would repeat exactly the solve just verified.
      cachedFrame =
        ownedPreparation &&
        physicalState?.simulationTimeMs === time / 1000 &&
        identicalPhysicalState(physicalState, advanced.transientState)
          ? advanced
          : withQuality(
              solveRcCircuitWithHeldArduino(
                activeDocument,
                time / 1000,
                snapshots(),
                advanced.transientState,
                hcSr04States,
                pingUltrasonicStates,
                servoStates,
                physicsPreparation(time),
                operatingPointReuse,
                eventPhysics ? thermalEpochs : undefined,
              ),
              time,
            );
    } else {
      cachedFrame = withQuality(
        solveCircuitWithHeldArduino(
          activeDocument,
          time / 1000,
          snapshots(),
          hcSr04States,
          pingUltrasonicStates,
          servoStates,
          preparation(),
          operatingPointReuse,
        ),
        time,
      );
    }
    cachedFrameTime = time;
    return cachedFrame;
  };
  const { observeSensors, selectedTriggerFall, nextSensorTime, advanceDueSensors } =
    createClockSensorObserver(
      () => activeDocument,
      hcSr04Components,
      pingUltrasonicComponents,
      servoComponents,
      hcSr04States,
      pingUltrasonicStates,
      servoStates,
      queryComponentId,
    );
  const sleepingDriveProbe =
    ownedPreparation &&
    !shaftPort &&
    !queryComponentId &&
    runnableBoards.length === 1 &&
    !usesInterrupts
      ? createSleepingDriveProbe(document)
      : undefined;
  // This template is confined to this private clock iteration. GPIO writes,
  // echo changes, external events and a changed document invalidate it.
  const driveProbe =
    sleepingDriveProbe &&
    boards.length === 1 &&
    !eventPhysics &&
    !usesPwm &&
    !trackSquareWave &&
    originalOwnedProducers()
      ? sleepingDriveProbe.accepts
      : undefined;
  // Keep the validated instruction cursor only inside this private batch.
  // Serial, servo edges and program changes replace its state or source.
  const stepInstruction =
    boards.length === 1 &&
    ((passiveReader && ownedPreparation?.bank) ||
      (driveProbe &&
        ownedPreparation?.layout &&
        !ownedPreparation.bank &&
        profile === 'electrothermal-v1'))
      ? createScanInstructionStepper()
      : advanceClockedArduinoRuntime;
  let driveAdvance: ReturnType<typeof takeDriveAdvance>;
  function* observeSensorsWithQuery(
    frame: NonNullable<ArduinoCircuitClockAdvance['result']>,
    time: number,
    phase: ArduinoCircuitHcSr04Barrier['phase'],
  ): Generator<ArduinoCircuitHcSr04Barrier, boolean, ClockResponse> {
    const highSince = selectedTriggerFall(frame, time);
    if (highSince === undefined) return observeSensors(frame, time);
    validatedOwner = undefined;
    const environment = yield {
      kind: 'query',
      componentId: queryComponentId!,
      atMicroseconds: time,
      triggerHighSinceMicroseconds: highSince,
      committedHorizonMicroseconds: closedHorizonMicroseconds,
      phase,
    };
    if (!environment || !('kind' in environment))
      throw new Error('The HC-SR04 clock resumed without its query response.');
    return observeSensors(frame, time, environment);
  }
  const isNonFatalPassiveNoSource = (frame: SolveResult): boolean =>
    boards.length === 0 &&
    !hasPhysics &&
    frame.status === 'invalid' &&
    frame.diagnostics.some((entry) => entry.code === 'no_source') &&
    !frame.diagnostics.some((entry) => entry.severity === 'error' && entry.code !== 'no_source');
  const nextPhysicsTime = (): number =>
    hasPhysics
      ? (Math.floor(
          Math.round((physicalState?.simulationTimeMs ?? 0) * 1000) / PHYSICS_QUANTUM_US,
        ) +
          1) *
        PHYSICS_QUANTUM_US
      : Number.POSITIVE_INFINITY;
  const nextShaftTime = (): number => {
    if (!winding) return Number.POSITIVE_INFINITY;
    if (reachedMicroseconds < 0) return 0;
    if (winding.atMicroseconds >= targetMicroseconds) return Number.POSITIVE_INFINITY;
    return Math.min(winding.atMicroseconds + TT_NATIVE_DRIVE_MAX_INTERVAL_US, targetMicroseconds);
  };
  const nextTime = (pwmTime = nextPwmTime()): number =>
    Math.min(
      ...runnableBoards.map((board) => {
        if (pendingProgramLoads.has(board.id)) return previous?.reachedMicroseconds ?? 0;
        const state = states.get(board.id);
        return state ? Math.round(state.resumeAtMs * 1000) : 0;
      }),
      inputs[nextInputIndex]?.atMicroseconds ?? Number.POSITIVE_INFINITY,
      nextSensorTime(),
      nextToneTime(),
      pwmTime,
      nextPhysicsTime(),
      nextShaftTime(),
      eventPhysics ? failureTime : Number.POSITIVE_INFINITY,
    );
  // Locate the first failed integer timestamp with the same thermal equation.
  // Monotone constant-load temperature/damage permits binary search with verified neighbours.
  let failureTime = Number.POSITIVE_INFINITY;
  const locateFailure = (frame: Pick<SolveResult, 'components'>): void => {
    failureTime = Number.POSITIVE_INFINITY;
    if (!eventPhysics || !physicalState) return;
    const from = Math.round(physicalState.simulationTimeMs * 1000);
    const until = nextPhysicsTime();
    for (const thermal of physicalState.thermal) {
      if (thermal.failureMode === 'open') continue;
      const component = activeDocument.components.find((c) => c.id === thermal.componentId)!;
      const profile = thermalProfileFor(component);
      const result = frame.components.find((c) => c.componentId === thermal.componentId);
      if (!profile || !result) continue;
      const epoch = thermalEpochs.get(thermal.componentId);
      const failed = (at: number) =>
        advanceThermalState(
          profile,
          result,
          epoch?.temperatureCelsius ?? thermal.temperatureCelsius,
          epoch?.accumulatedDamage ?? thermal.accumulatedDamage,
          (at - (epoch?.atMicroseconds ?? from)) / 1_000_000,
        ).failed;
      if (!failed(until)) continue;
      let low = from,
        high = until;
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (failed(middle)) high = middle;
        else low = middle;
      }
      failureTime = Math.min(failureTime, high);
    }
  };
  const solveCheckpoint =
    operatingPointReuse &&
    createArduinoElectricalCheckpointSolver(activeDocument, operatingPointReuse);
  let checkpointQuality:
    { owner: object; verify: ReturnType<typeof createArduinoCheckpointQuality> } | undefined;
  const checkedCheckpoint = (time: number) => {
    // At the endpoint, use the full solve instead of building a one-use
    // layout. Dense loops can still reuse any layout built on earlier edges.
    if (time === targetMicroseconds && !checkpointQuality) return undefined;
    const quality = ownership?.quality;
    if (
      !quality ||
      usesPwm ||
      !solveCheckpoint ||
      !ownership?.runtime ||
      !eventPhysics ||
      inputs.length ||
      !physicalState ||
      quality.document !== activeDocument ||
      quality.circuit !== qualityCircuit
    )
      return undefined;
    const prepared = preparation();
    if (!prepared) return undefined;
    const handle = solveCheckpoint(
      prepared,
      snapshots(),
      time / 1000,
      physicalState,
      thermalEpochs,
    );
    if (!handle) return undefined;
    if (checkpointQuality?.owner !== quality.layout.owner)
      checkpointQuality = {
        owner: quality.layout.owner,
        verify: createArduinoCheckpointQuality(
          activeDocument,
          quality.circuit,
          quality.layout.owner,
        ),
      };
    return checkpointQuality.verify(handle);
  };
  const commitPhysics = (time: number): boolean => {
    const advanced = checkedCheckpoint(time) ?? advancePhysics(time);
    if (!advanced.solved || !advanced.quality.passed || !advanced.transientState) return false;
    observers?.observeLedState?.(time, advanced.components);
    physicalState = advanced.transientState;
    cachedFrame = undefined;
    for (const thermal of physicalState.thermal) {
      const component = activeDocument.components.find((c) => c.id === thermal.componentId)!;
      const profile = thermalProfileFor(component);
      const result = advanced.components.find((c) => c.componentId === thermal.componentId);
      if (!profile || !result) continue;
      const load = advanceThermalState(
        profile,
        result,
        thermal.temperatureCelsius,
        thermal.accumulatedDamage,
        0,
      ).loadRatio;
      const epoch = thermalEpochs.get(thermal.componentId);
      if (!epoch || epoch.loadRatio !== load || thermal.failureMode === 'open')
        thermalEpochs.set(thermal.componentId, {
          componentId: thermal.componentId,
          atMicroseconds: time,
          temperatureCelsius: thermal.temperatureCelsius,
          accumulatedDamage: thermal.accumulatedDamage,
          loadRatio: load,
        });
    }
    locateFailure(advanced);
    return true;
  };
  if (eventPhysics) {
    if (!physicalState && !commitPhysics(0))
      return fault('physical_advance_failed', 'Initial physical frame failed.');
    if (ownedPreparation && ownedPreparation.physicalState === physicalState)
      failureTime = ownedPreparation.failureTime ?? Number.POSITIVE_INFINITY;
    else if (
      !previous?.physicalState ||
      observers?.observeLedState ||
      !originalOwnedProducers() ||
      !cannotFailBeforeBarrier(activeDocument, thermalEpochs, nextPhysicsTime())
    ) {
      const checkpointTime = Math.round(physicalState!.simulationTimeMs * 1000);
      const frame = sample(checkpointTime);
      locateFailure(frame);
      if (frame.solved && frame.quality.passed)
        observers?.observeLedState?.(checkpointTime, frame.components);
    }
  }
  if (!eventPhysics && observers?.observeRawDisplayState && !observers.rawDisplayInitialObserved) {
    const from = previous?.reachedMicroseconds ?? 0;
    // The optical left endpoint can be the checked held state of the
    // preceding window. This read neither commits heat nor rounds the clock.
    if (previous && ownedPreparation?.bank) preparation();
    const held = passiveSample(from);
    if (held) observers.observeRawDisplayState(from, held.components);
    else {
      const frame = sample(from);
      if (frame.solved && frame.quality.passed)
        observers.observeRawDisplayState(from, frame.components);
      else observers.invalidateRawDisplayState?.();
    }
    observers.rawDisplayInitialObserved = true;
  }
  function* requestShaftSample(
    interval:
      | {
          readonly measured: ArduinoCircuitShaftSample;
          readonly accepted: NonNullable<ReturnType<typeof solveShaftFrame>['accepted']>;
          readonly frame: ReturnType<typeof solveShaftFrame>['frame'];
        }
      | undefined,
    toMicroseconds: number,
  ): Generator<ArduinoCircuitShaftBarrier, ArduinoCircuitShaftSample, ClockResponse> {
    const base = {
      componentId: shaftPort!.componentId,
      port: shaftPort!.port,
      axis: 'positive-output-shaft' as const,
      fromMicroseconds: interval?.measured.measuredAtMicroseconds ?? 0,
      toMicroseconds,
      committedHorizonMicroseconds: closedHorizonMicroseconds,
    };
    validatedOwner = undefined;
    const reply = yield interval
      ? {
          ...base,
          kind: 'shaft-interval',
          leftShaft: interval.measured,
          winding: interval.accepted.transition,
          windingVoltageVolt: interval.accepted.voltageVolt,
          components: interval.frame.components,
          quality: interval.frame.quality,
        }
      : { ...base, kind: 'shaft-start' };
    if (
      !reply ||
      !('measuredAtMicroseconds' in reply) ||
      reply.measuredAtMicroseconds !== toMicroseconds
    )
      throw new Error('The TT clock resumed without its native shaft sample.');
    return reply;
  }
  if (shaftPort) shaft = yield* requestShaftSample(undefined, 0);
  // A returned frame is never a speculative MCU state. Failure discards this whole batch.
  const suspendedClock = queryComponentId !== undefined || shaftPort !== undefined;
  const retainedBoard =
    retainOwnedClock &&
    ownership &&
    eventPhysics &&
    inputs.length === 0 &&
    compileDiagnostics.size === 0
      ? runnableBoards[0]
      : undefined;
  const invalidContinuation = () =>
    fault(
      'invalid_clock_continuation',
      'Продолжение не соответствует схеме, программе или достигнутому времени. Нужен Reset.',
    );
  let clockEvents = 0;
  let prefix =
    request?.sleepingPrefix?.actualHorizon === undefined ? request?.sleepingPrefix : undefined;
  for (;;) {
    const pwmTime = nextPwmTime();
    const time = nextTime(pwmTime);
    if (
      !prefix &&
      (time > targetMicroseconds || !(suspendedClock || clockEvents < budget || retainedBoard))
    )
      break;
    if (prefix) {
      // A mixed circuit or multiplexed display only imports the checkpoint.
      // It has no retainedBoard and always pauses BEFORE the first event.
      const runtime = retainedBoard && states.get(retainedBoard.id);
      // The loop below is independent of the endpoint while the sleeping MCU has nothing
      // to execute and the next event is a strictly earlier fixed physics barrier.
      const ordinaryTick =
        runtime &&
        !suspendedClock &&
        !winding &&
        clockEvents < budget &&
        pendingProgramLoads.size === 0 &&
        time < targetMicroseconds &&
        time === nextPhysicsTime() &&
        failureTime > time &&
        !runtime.pulseWait &&
        !runtime.interrupts &&
        time !== pwmTime &&
        !runtime.ultrasonicAdapter &&
        !runtime.servo &&
        Object.keys(runtime.tones).length === 0 &&
        Math.round(runtime.resumeAtMs * 1000) > time;
      if (!ordinaryTick) {
        prefix.waiting = true;
        validatedOwner = undefined;
        yield { kind: 'owned-clock-pause', checkpoint };
        const actual = prefix.actualHorizon;
        if (actual === undefined || !integerTime(actual) || actual < targetMicroseconds)
          return invalidContinuation();
        targetMicroseconds = actual;
        prefix = undefined;
        continue;
      }
    }
    if (retainedBoard && clockEvents >= budget) {
      const runtime = states.get(retainedBoard.id);
      const source = loadedSources.get(retainedBoard.id);
      if (
        !ownership?.runtime ||
        pendingProgramLoads.size !== 0 ||
        !runtime ||
        typeof source !== 'string' ||
        source !== ownership.source
      )
        break;
      rememberPhysics();
      validatedOwner = undefined;
      yield { kind: 'owned-clock-pause', checkpoint };
      // The admitted document, board identity and empty input history were
      // imported once. Recheck the changing checkpoint fields before work.
      if (thermalEpochs.size !== (physicalState?.thermal.length ?? 0)) return invalidContinuation();
      let epochIndex = 0;
      for (const epoch of thermalEpochs.values())
        if (
          invalidClockThermalEpoch(
            epoch,
            physicalState?.thermal[epochIndex++]?.componentId,
            reachedMicroseconds,
          )
        )
          return invalidContinuation();
      if (
        !integerTime(reachedMicroseconds) ||
        reachedMicroseconds > targetMicroseconds ||
        invalidClockPhysicalCheckpoint(document, profile, reachedMicroseconds, physicalState) ||
        !matchesOwnedRuntime(ownership.runtime, source, runtime) ||
        runtime.clockProfile !== 'instruction-us-v1' ||
        runtime.faults.length > 0 ||
        runtime.virtualTimeMs > reachedMicroseconds / 1000 ||
        runtime.resumeAtMs <= reachedMicroseconds / 1000
      )
        return invalidContinuation();
      // Retain the position inside the last virtual batch of a coalesced loop.
      events.length = 0;
      cachedFrame = undefined;
      cachedFrameTime = -1;
      clockEvents %= budget;
    }
    const pwmDue = pwmTime === time;
    if (pwmDue) cachedFrame = undefined;
    if (suspendedClock) {
      // A due operation may leave other work scheduled at the very same timestamp.
      // Only a timestamp strictly behind the next operation is externally committed.
      if (reachedMicroseconds >= 0 && reachedMicroseconds < time) {
        closedHorizonMicroseconds = Math.max(closedHorizonMicroseconds, reachedMicroseconds);
        shaftPort?.onCheckpoint(closedHorizonMicroseconds);
      }
      if (clockEvents >= budget) {
        validatedOwner = undefined;
        yield { kind: 'working', committedHorizonMicroseconds: closedHorizonMicroseconds };
        clockEvents = 0;
      }
    }
    if (winding && shaft && winding.atMicroseconds < time) {
      const { frame, accepted } = solveShaftFrame(time);
      if (
        !frame.solved ||
        !frame.quality.passed ||
        !frame.transientState ||
        !accepted ||
        accepted.transition.state.failureMode !== 'none'
      )
        return fault(
          'tt_shaft_electrical_advance_failed',
          frame.diagnostics.map((entry) => entry.message).join(' ') ||
            'The TT electrical interval failed acceptance.',
        );
      shaft = yield* requestShaftSample({ measured: shaft, accepted, frame }, time);
      // The electrical interval and its same-time physical response become private
      // state together. Arduino and peripherals still have their original order at t.
      winding = accepted.transition.state;
      physicalState = frame.transientState;
      cachedFrame = undefined;
    }
    const onlyBoard = runnableBoards[0];
    const currentRuntime = onlyBoard ? states.get(onlyBoard.id) : undefined;
    const electricalBarrier = Math.min(
      pwmTime,
      nextPhysicsTime(),
      failureTime,
      inputs[nextInputIndex]?.atMicroseconds ?? Number.POSITIVE_INFINITY,
    );
    if (
      onlyBoard &&
      !usesInterrupts &&
      currentRuntime?.servo &&
      profile === 'dc-inputs-v1' &&
      servoComponents.length &&
      servoComponents.length + 1 === document.components.length &&
      !pendingProgramLoads.size &&
      !currentRuntime.loopIterationActive &&
      time < electricalBarrier
    ) {
      const held = advanceHeldServoLoop(
        currentRuntime,
        arduinoLoopCode(executionSources.get(onlyBoard.id)!),
        time,
        Math.min(
          targetMicroseconds + 1,
          time + budget - clockEvents,
          nextToneTime(),
          electricalBarrier,
        ),
      );
      if (held) {
        states.set(onlyBoard.id, held);
        reachedMicroseconds = Math.round(held.virtualTimeMs * 1000);
        clockEvents += reachedMicroseconds - time + 1;
        continue;
      }
    }
    if (
      eventPhysics &&
      !usesInterrupts &&
      onlyBoard &&
      nextToneTime() === Number.POSITIVE_INFINITY &&
      !currentRuntime?.pulseWait &&
      !currentRuntime?.ultrasonicAdapter &&
      !currentRuntime?.servo &&
      time < electricalBarrier
    ) {
      const source = executionSources.get(onlyBoard.id)!;
      if (ownership && ownership.runtime === undefined) {
        ownership.runtime = createOwnedClockedArduinoRuntime(source, currentRuntime, {
          accountForStableLoops: true,
          retainEventHistory: true,
        });
        ownership.source = source;
      }
      let readFailed = false;
      const advanced = ownership?.runtime
        ? ownership.runtime.advance(
            Math.min(targetMicroseconds, electricalBarrier - 1) / 1000,
            budget - clockEvents,
            true,
            ownership.loopWindow,
          )
        : advanceClockedArduinoRuntime(
            source,
            {},
            Math.min(targetMicroseconds, electricalBarrier - 1) / 1000,
            currentRuntime,
            ({ simulationTimeMs, pinModes }) => {
              const at = Math.round(simulationTimeMs * 1000);
              if (!commitPhysics(at)) readFailed = true;
              return adcInputs(
                onlyBoard.id,
                at,
                sample(at).components.find((c) => c.componentId === onlyBoard.id)
                  ?.terminalVoltages ?? {},
                pinModes,
              );
            },
            { instructionBudget: budget - clockEvents, stopAtElectricalBoundary: true },
          );
      if (readFailed || advanced.executionStatus === 'fault')
        return fault(
          'arduino_execution_failed',
          advanced.diagnostics.map((d) => d.message).join(' ') || 'Electrical read failed.',
        );
      const changed =
        advanced.events.some(
          (event) =>
            event.kind === 'pin-mode-change' ||
            event.kind === 'output-change' ||
            event.kind === 'tone-start' ||
            event.kind === 'tone-stop',
        ) || advanced.state.servo !== currentRuntime?.servo;
      const at = Math.round(advanced.state.virtualTimeMs * 1000);
      if (changed && !commitPhysics(at))
        return fault('physical_advance_failed', 'Electrical event physical advance failed.');
      states.set(onlyBoard.id, advanced.state);
      loadedSources.set(onlyBoard.id, source);
      pendingProgramLoads.delete(onlyBoard.id);
      events.push(...advanced.events.map((event) => ({ ...event, componentId: onlyBoard.id })));
      if (changed) {
        cachedFrame = undefined;
        if (!commitPhysics(at))
          return fault('physical_advance_failed', 'Electrical event settle failed.');
      }
      reachedMicroseconds = at;
      clockEvents += Math.max(1, advanced.executedInstructions ?? 1);
      if (retainedBoard && clockEvents > budget) events.length = 0;
      continue;
    }
    const dueSensorEdge = advanceDueSensors(time);
    let sensorOutputChanged = dueSensorEdge;
    if (sensorOutputChanged) cachedFrame = undefined;
    const failureDue = eventPhysics && failureTime === time;
    const physicsDue = nextPhysicsTime() === time || failureDue;
    if (
      sensorOutputChanged ||
      pwmDue ||
      pendingProgramLoads.size ||
      time === inputs[nextInputIndex]?.atMicroseconds
    )
      driveAdvance = undefined;
    const sleeping =
      sleepingDriveProbe &&
      physicsDue &&
      !failureDue &&
      !sensorOutputChanged &&
      !pwmDue &&
      time < targetMicroseconds &&
      time < (inputs[nextInputIndex]?.atMicroseconds ?? Number.POSITIVE_INFINITY) &&
      currentRuntime &&
      !pendingProgramLoads.size &&
      !currentRuntime.pulseWait &&
      !currentRuntime.interrupts &&
      !currentRuntime.ultrasonicAdapter &&
      Math.round(currentRuntime.resumeAtMs * 1000) > time &&
      nextToneTime() > time &&
      arduinoServoNextDueMicroseconds(currentRuntime.servo) > time;
    // The public observation still runs the full solver at the requested horizon.
    let driveSample =
      driveAdvance && physicalState
        ? driveAdvance.advance(
            physicalState,
            time / 1000,
            sleeping ? sleepingDriveProbe.stableSignals : undefined,
          )
        : undefined;
    let heldPoint: ReturnType<typeof passiveSample>;
    let toneSample: Pick<SolveResult, 'components'> | undefined;
    if (hasPhysics && eventPhysics) {
      if (!commitPhysics(time)) return fault('physical_advance_failed', 'Physical barrier failed.');
    } else if (driveSample) {
      physicalState = driveSample.state;
      cachedFrame = undefined;
      if (driveSample.sleeping) {
        if (observeSensors(driveSample, time)) driveAdvance = undefined;
        reachedMicroseconds = time;
        clockEvents++;
        continue;
      }
    } else if (hasPhysics && !winding) {
      heldPoint = passiveSample(time);
      if (heldPoint) {
        physicalState = heldPoint.state;
      } else {
        const advanced = advancePhysics(time);
        if (!advanced.solved || !advanced.quality.passed || !advanced.transientState)
          return fault(
            'physical_advance_failed',
            advanced.diagnostics
              .filter((entry) => entry.severity !== 'info')
              .map((entry) => entry.message)
              .join(' ') ||
              'Не удалось согласовать токи, напряжения и мощность на этом шаге расчёта.',
          );
        physicalState = advanced.transientState;
        if (driveProbe)
          driveAdvance = driveProbe(advanced)
            ? takeDriveAdvance(solvePreparation, advanced.nodes)
            : undefined;
        // The freshly seeded matrix includes any due Echo switch. Project
        // a checked zero-time hold, never the transient winding voltages.
        if (
          driveAdvance &&
          time < targetMicroseconds &&
          !pwmDue &&
          !pendingProgramLoads.size &&
          time !== inputs[nextInputIndex]?.atMicroseconds
        ) {
          const components = driveAdvance.hold(physicalState);
          if (components) driveSample = { state: physicalState, components };
          else driveAdvance = undefined;
        }
        // A sleeping CPU cannot consume ADC, pulse or interrupt inputs on
        // this tick. Still observe all peripherals at their normal timestamp.
        if (sleeping && sleepingDriveProbe.accepts(advanced)) {
          if (observeSensors(advanced, time)) driveAdvance = undefined;
          cachedFrame = undefined;
          reachedMicroseconds = time;
          clockEvents++;
          continue;
        }
        // In this passive load only a failure can change a resistance while
        // integrating. Reuse the checked pre-instruction voltages, never a
        // previous tone edge or a frame after a GPIO/input change.
        if (
          !pwmDue &&
          ownedPreparation?.piezo &&
          time < targetMicroseconds &&
          physicalState.thermal.every((t) => t.failureMode !== 'open')
        )
          toneSample = advanced;
      }
      cachedFrame = undefined;
    }
    // The physical step and its quality check above already ran. Strict-v2 can
    // observe lazily at MCU reads; the narrow legacy button route may only skip
    // an extra observation while the MCU sleeps past this input-free barrier.
    // A fixed battery load can defer the identical read until the next change.
    const lazyPhysicsObservation =
      ((fixedLoad && time < targetMicroseconds) ||
        eventPhysics ||
        (sleepingButtonPhysics &&
          runnableBoards.every((board) => {
            const runtime = states.get(board.id);
            return runtime !== undefined && Math.round(runtime.resumeAtMs * 1000) > time;
          }))) &&
      physicsDue &&
      !failureDue &&
      !sensorOutputChanged &&
      hcSr04Components.length === 0 &&
      pingUltrasonicComponents.length === 0 &&
      servoComponents.length === 0 &&
      (inputs[nextInputIndex]?.atMicroseconds ?? Number.POSITIVE_INFINITY) > time &&
      physicalState?.thermal.every((thermal) => thermal.failureMode !== 'open') &&
      runnableBoards.every((board) => {
        const runtime = states.get(board.id);
        return (
          !pendingProgramLoads.has(board.id) &&
          runtime !== undefined &&
          !runtime.pulseWait &&
          !runtime.interrupts &&
          !pwmDue &&
          !runtime.ultrasonicAdapter &&
          !runtime.servo &&
          Object.keys(runtime.tones).length === 0
        );
      });
    if (
      lazyPhysicsObservation &&
      runnableBoards.every((board) => Math.round(states.get(board.id)!.resumeAtMs * 1000) > time)
    ) {
      reachedMicroseconds = time;
      clockEvents++;
      continue;
    }
    let inputChanged = false;
    while (inputs[nextInputIndex]?.atMicroseconds === time) {
      const input = inputs[nextInputIndex++]!;
      if (input.property === 'serialRx') {
        const state = states.get(input.componentId);
        if (state?.serial?.begun) {
          const serial = enqueueArduinoSerialRx(state.serial, time, input.value as string);
          states.set(input.componentId, {
            ...state,
            serial,
            ...(state.serial.wait && serial.rx?.length
              ? { resumeAtMs: Math.min(state.resumeAtMs, time / 1000) }
              : {}),
          });
        }
        continue;
      }
      activeDocument = applyInput(activeDocument, input);
      cachedFrame = undefined;
      inputChanged = true;
    }
    let frame: ReturnType<typeof sample> | undefined;
    let observationFault: ArduinoCircuitClockAdvance | undefined;
    const observe = () => {
      frame ??= sample(time);
      if (!frame.solved && !isNonFatalPassiveNoSource(frame))
        observationFault = fault(
          'electrical_sample_failed',
          frame.diagnostics.map((entry) => entry.message).join(' '),
        );
      else if (!frame.quality.passed && !isNonFatalPassiveNoSource(frame))
        observationFault = fault(
          'electrical_quality_failed',
          'Не выполнены проверки конечности, KCL или напряжения источников.',
        );
      return frame;
    };
    // Only a checked passive circuit without peripherals can use this
    // projection. Public observations still materialize a fresh full frame.
    const passive =
      !lazyPhysicsObservation &&
      (inputChanged ? undefined : (toneSample ?? heldPoint ?? passiveSample(time)));
    let electricalEcho = false;
    if (driveSample) {
      // The v1 barrier skips pre-MCU observations after a due sensor edge.
      if (!dueSensorEdge)
        sensorOutputChanged = observeSensors(driveSample, time, undefined, () => {
          electricalEcho = true;
        });
    } else if (passive) {
      observers?.observeRawDisplayState?.(time, passive.components);
    } else if (!lazyPhysicsObservation) {
      const observed = observe();
      if (observationFault) return observationFault;
      if (!eventPhysics) observers?.observeRawDisplayState?.(time, observed.components);
      if (!sensorOutputChanged) {
        sensorOutputChanged =
          queryComponentId === undefined
            ? observeSensors(observed, time)
            : yield* observeSensorsWithQuery(observed, time, 'pre-mcu');
      } else if (
        queryComponentId !== undefined &&
        selectedTriggerFall(observed, time) !== undefined
      ) {
        // The v1 short-circuit above skips all pre-MCU sensors after a due output change.
        // Opt-in cannot establish this edge's ordering without changing that rule.
        return fault(
          'ambiguous_hc_sr04_query_order',
          'A due sensor output masked a selected Trig edge.',
        );
      }
    }
    const updates: [string, ArduinoRuntimeState, string][] = [];
    let electricalStateChanged = pwmDue;
    for (const board of runnableBoards) {
      const state = states.get(board.id);
      const pulseInputSample =
        Boolean(state?.pulseWait || state?.interrupts?.external.length) &&
        (inputChanged || physicsDue || sensorOutputChanged || pwmDue);
      const toneBarrierDue =
        arduinoServoNextDueMicroseconds(state?.servo) === time ||
        Object.values(state?.tones ?? {}).some(
          (tone) =>
            tone &&
            isArduinoTimedWaveformState(tone) &&
            arduinoWaveformNextDueMicroseconds(tone) === time,
        );
      if (
        !pendingProgramLoads.has(board.id) &&
        state &&
        Math.round(state.resumeAtMs * 1000) > time &&
        !pulseInputSample &&
        !toneBarrierDue
      )
        continue;
      const executionSource = executionSources.get(board.id)!;
      const sampledInputs =
        driveSample?.components ?? (passive ? passive.components : frame?.components);
      const advanced = ownership?.runtime
        ? ownership.runtime.advance(time / 1000, 1)
        : stepInstruction(
            executionSource,
            sampledInputs?.find((entry) => entry.componentId === board.id)?.terminalVoltages ?? {},
            time / 1000,
            state,
            ({ pinModes }) =>
              adcInputs(
                board.id,
                time,
                (lazyPhysicsObservation ? observe().components : sampledInputs)?.find(
                  (entry) => entry.componentId === board.id,
                )?.terminalVoltages ?? {},
                pinModes,
              ),
            { instructionBudget: 1, pulseInputSample },
          );
      // A failed lazy read precedes any interpreter failure and discards all of
      // this batch's effects, just like the eager observation did before execution.
      if (observationFault) return observationFault;
      if (advanced.executionStatus === 'fault')
        return fault(
          'arduino_execution_failed',
          advanced.diagnostics.map((entry) => entry.message).join(' '),
        );
      updates.push([board.id, advanced.state, executionSource]);
      events.push(...advanced.events.map((event) => ({ ...event, componentId: board.id })));
      if (advanced.state.servo !== state?.servo) electricalStateChanged = true;
      if (
        advanced.events.some(
          (event) =>
            event.kind === 'pin-mode-change' ||
            event.kind === 'output-change' ||
            event.kind === 'tone-start' ||
            event.kind === 'tone-stop',
        )
      )
        electricalStateChanged = true;
      if (advanced.events.length > 0) cachedFrame = undefined;
    }
    // Commit together, after ALL due boards have consumed the same electrical frame.
    for (const [id, state, loadedSource] of updates) {
      states.set(id, state);
      loadedSources.set(id, loadedSource);
      pendingProgramLoads.delete(id);
    }
    let waveformOutputChanged = false;
    let toneOutputChanged = false;
    for (const board of runnableBoards) {
      const state = states.get(board.id)!;
      const tones = { ...state.tones } as Partial<Record<Terminal, ArduinoToneState>>;
      let stateChanged = false;
      for (const [terminal, tone] of Object.entries(state.tones) as [
        Terminal,
        ArduinoToneState,
      ][]) {
        if (!isArduinoTimedWaveformState(tone) || arduinoWaveformNextDueMicroseconds(tone) !== time)
          continue;
        const advanced = advanceArduinoTimedWaveform(tone, time);
        if (advanced.state) tones[terminal] = advanced.state;
        else delete tones[terminal];
        stateChanged = true;
        waveformOutputChanged ||= advanced.levelChanged;
        toneOutputChanged ||= advanced.levelChanged;
      }
      let nextState = stateChanged ? { ...state, tones } : state;
      if (nextState.servo && arduinoServoNextDueMicroseconds(nextState.servo) === time) {
        const advanced = advanceArduinoServoWaveforms(nextState.servo, time);
        nextState = { ...nextState, servo: advanced.state };
        waveformOutputChanged ||= advanced.levelChanged;
        stateChanged = true;
      }
      if (stateChanged) states.set(board.id, nextState);
    }
    // Only an isolated Servo edge can reuse the pre-MCU private sample.
    // Writes, input, echo and tone transitions still use the full solver.
    const servo =
      driveSample &&
      waveformOutputChanged &&
      !electricalStateChanged &&
      !toneOutputChanged &&
      !electricalEcho &&
      !inputChanged &&
      states.get(runnableBoards[0]!.id)?.servo;
    const projected =
      servo && physicalState ? driveAdvance?.servoEdge(physicalState, servo) : undefined;
    if (waveformOutputChanged) {
      electricalStateChanged = true;
      cachedFrame = undefined;
    }
    // A due echo invalidated the previous bridge before advancePhysics.
    // The replacement already includes that edge. Keep it only if the
    // settled pre-MCU sample also passes the same drive checks. An edge
    // observed after the solve must still invalidate the replacement.
    if (
      (electricalStateChanged && !projected) ||
      inputChanged ||
      (sensorOutputChanged &&
        (electricalEcho || !driveSample) &&
        !(dueSensorEdge && driveAdvance && frame?.quality.passed && driveProbe?.(frame)))
    )
      driveAdvance = undefined;
    if (electricalStateChanged) {
      const pulseWaiters = runnableBoards.filter((board) => {
        const runtime = states.get(board.id);
        return runtime?.pulseWait || runtime?.interrupts?.external.length;
      });
      if (
        pulseWaiters.length > 0 ||
        hcSr04Components.length > 0 ||
        pingUltrasonicComponents.length > 0 ||
        servoComponents.length > 0
      ) {
        // At a PWM-only edge the pre-MCU sample already verified the new
        // level. Keep it only inside this private, unchanged clock barrier.
        if (
          !ownedPreparation ||
          !pwmDue ||
          !frame ||
          updates.length ||
          inputChanged ||
          sensorOutputChanged ||
          waveformOutputChanged ||
          queryComponentId !== undefined
        )
          cachedFrame = undefined;
        let echoChanged = false;
        const markEcho = () => {
          echoChanged = true;
        };
        let postCommitFrame = projected ? undefined : sample(time);
        if (postCommitFrame) {
          if (!postCommitFrame.solved && !isNonFatalPassiveNoSource(postCommitFrame))
            return fault(
              'electrical_sample_failed',
              postCommitFrame.diagnostics.map((entry) => entry.message).join(' '),
            );
          if (!postCommitFrame.quality.passed && !isNonFatalPassiveNoSource(postCommitFrame))
            return fault(
              'electrical_quality_failed',
              'Не выполнены проверки конечности, KCL или напряжения источников.',
            );
        }
        const changed =
          queryComponentId === undefined
            ? observeSensors(
                postCommitFrame ?? { components: projected! },
                time,
                undefined,
                markEcho,
              )
            : yield* observeSensorsWithQuery(postCommitFrame!, time, 'post-gpio');
        if (changed) {
          cachedFrame = undefined;
          if (echoChanged) driveAdvance = undefined;
          // Servo motion only changes the mechanical observation. A real Echo
          // switch must be settled and validated before the MCU samples it.
          if (!driveProbe || (echoChanged && pulseWaiters.length)) {
            frame = undefined;
            postCommitFrame = observe();
            if (observationFault) return observationFault;
          }
        }
        if (
          driveProbe &&
          !echoChanged &&
          postCommitFrame?.quality.passed &&
          driveProbe(postCommitFrame)
        )
          driveAdvance = takeDriveAdvance(solvePreparation, postCommitFrame.nodes);
        const postCommitComponents = postCommitFrame?.components ?? projected!;
        const pulseUpdates: [string, ArduinoRuntimeState, string][] = [];
        for (const board of pulseWaiters) {
          const executionSource = executionSources.get(board.id)!;
          const advanced = advanceClockedArduinoRuntime(
            executionSource,
            postCommitComponents.find((entry) => entry.componentId === board.id)
              ?.terminalVoltages ?? {},
            time / 1000,
            states.get(board.id),
            undefined,
            { instructionBudget: 1, pulseInputSample: true },
          );
          if (advanced.executionStatus === 'fault')
            return fault(
              'arduino_execution_failed',
              advanced.diagnostics.map((entry) => entry.message).join(' '),
            );
          pulseUpdates.push([board.id, advanced.state, executionSource]);
          events.push(...advanced.events.map((event) => ({ ...event, componentId: board.id })));
        }
        for (const [id, state, loadedSource] of pulseUpdates) {
          states.set(id, state);
          loadedSources.set(id, loadedSource);
        }
      }
    }
    if (eventPhysics && electricalStateChanged) {
      if (!commitPhysics(time))
        return fault('physical_advance_failed', 'Electrical settle failed.');
    }
    if (!eventPhysics && electricalStateChanged && observers?.observeRawDisplayState) {
      // An optical read is a zero-duration observation, never a physical checkpoint.
      // Record the settled held state after all same-time GPIO updates are committed.
      const point = passiveSample(time);
      if (point) observers.observeRawDisplayState(time, point.components);
      else {
        const settled = sample(time);
        if (settled.solved && settled.quality.passed)
          observers.observeRawDisplayState(time, settled.components);
        else observers.invalidateRawDisplayState?.();
      }
    }
    reachedMicroseconds = time;
    clockEvents++;
  }
  const ready = nextTime() > targetMicroseconds;
  if (ready) {
    reachedMicroseconds = targetMicroseconds;
    for (const board of boards) {
      const executionSource = executionSources.get(board.id);
      if (executionSource === undefined) {
        states.set(board.id, resetRuntimeAt(targetMicroseconds));
        loadedSources.set(board.id, null);
        continue;
      }
      // A display horizon is not a D2/D3 or pulseIn sample.
      const advanced = advanceClockedArduinoRuntime(
        executionSource,
        {},
        targetMicroseconds / 1000,
        states.get(board.id),
        undefined,
        { alignIdleClock: true },
      );
      if (advanced.executionStatus !== 'ready' || advanced.events.length > 0)
        return fault('clock_alignment_failed', 'Платы не достигли общего горизонта.');
      states.set(board.id, advanced.state);
      loadedSources.set(board.id, executionSource);
      pendingProgramLoads.delete(board.id);
    }
  }
  function rememberPhysics(): void {
    if (ownedPreparation && eventPhysics) {
      if (physicalState) ownedPreparation.physicalState = physicalState;
      ownedPreparation.failureTime = failureTime;
    }
  }
  function checkpoint(): ArduinoCircuitClockState {
    if (ownedPreparation && compileDiagnostics.size === 0) {
      ownedPreparation.activeDocument = activeDocument;
      ownedPreparation.appliedInputs = nextInputIndex;
    }
    return {
      version: 1,
      profile,
      documentDigest: digest,
      reachedMicroseconds,
      inputs: inputs.map((event) => ({ ...event })),
      nextInputIndex,
      ...(physicalState ? { physicalState } : {}),
      ...(eventPhysics ? { thermalEpochs: [...thermalEpochs.values()] } : {}),
      ...(hcSr04Components.length > 0
        ? {
            hcSr04: hcSr04Components.map((component) => ({
              componentId: component.id,
              runtime: hcSr04States.get(component.id)!,
            })),
          }
        : {}),
      ...(pingUltrasonicComponents.length > 0
        ? {
            pingUltrasonic: pingUltrasonicComponents.map((component) => ({
              componentId: component.id,
              runtime: pingUltrasonicStates.get(component.id)!,
            })),
          }
        : {}),
      ...(servoComponents.length > 0
        ? {
            servoMotors: servoComponents.map((component) => ({
              componentId: component.id,
              runtime: servoStates.get(component.id)!,
            })),
          }
        : {}),
      boards: boards.map((board) => ({
        componentId: board.id,
        loadedSource: loadedSources.get(board.id) ?? null,
        runtime: states.get(board.id)!,
      })),
    };
  }
  rememberPhysics();
  const state = checkpoint();
  let result: ArduinoCircuitClockAdvance['result'] = null;
  if (ready) {
    // Refresh the moving shaft at the observation horizon between pulses.
    if (servoComponents.length && cachedFrameTime !== targetMicroseconds) cachedFrame = undefined;
    const frame = sample(targetMicroseconds);
    if (!frame.solved && !isNonFatalPassiveNoSource(frame))
      return fault(
        'electrical_sample_failed',
        frame.diagnostics.map((entry) => entry.message).join(' '),
      );
    if (!frame.quality.passed && !isNonFatalPassiveNoSource(frame))
      return fault(
        'electrical_quality_failed',
        'Не выполнены проверки конечности, KCL или напряжения источников.',
      );
    if (eventPhysics && frame.solved && frame.quality.passed)
      observers?.observeLedState?.(targetMicroseconds, frame.components);
    if (!eventPhysics && frame.solved && frame.quality.passed)
      observers?.observeRawDisplayState?.(targetMicroseconds, frame.components);
    // The public controller observation contains ordinary stable data fields.
    // Reading these private projections once materializes their detached values.
    if (ownership?.runtime)
      for (const board of state.boards) {
        void board.runtime.variables;
        void board.runtime.locals;
        void board.runtime.scopes;
      }
    shaftPort?.onCheckpoint(targetMicroseconds);
    result = {
      ...frame,
      controllerState: {
        version: 1,
        simulationTimeMs: targetMicroseconds / 1000,
        boards: state.boards,
      },
    };
  }
  return {
    executionStatus: ready ? 'ready' : 'yielded',
    result,
    state,
    events,
    diagnostics: [...compileDiagnostics.values()],
  };
}
