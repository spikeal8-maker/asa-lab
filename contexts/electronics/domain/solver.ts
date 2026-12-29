import { applyThermalObservations } from './models/thermal-observation.js';
import {
  createPassiveScanReader as passiveReader,
  createScanProjection,
  type ScanBank,
  scanPointKey,
  nextThermalEntry,
  compileThermalColumns,
  type ArduinoThermalColumn,
} from './passive-scan.js';
import { withDiagnosticAnchors } from './diagnostic-anchors.js';
import {
  terminalsForComponent,
  type ElectronicsDocument,
  type SchematicComponent,
  type Terminal,
} from './document.js';
import {
  ARDUINO_GROUND_TERMINALS,
  arduinoOutputBranchesFromSnapshot,
  arduinoProgrammedToneOutputsFromSnapshot,
  arduinoRuntimeSnapshot,
  isArduinoUno,
  type ArduinoRuntimeSnapshot,
} from './arduino-model.js';
import {
  advanceArduinoRuntime,
  type ArduinoRuntimeState,
  type ArduinoTerminalVoltages,
} from './arduino-program-runtime.js';
import { analyseArduinoSourceSupport } from './arduino-capabilities.js';
import {
  PHOTORESISTOR_PROFILE,
  photoresistorIlluminanceWithLampLux,
  photoresistorLightSourceId,
  photoresistorResistanceAtIlluminanceOhm,
  photoresistorResistanceOhm,
} from './photoresistor-model.js';
import { switchSelectedTerminal, switchContactClosed } from './switch-topology.js';
import { buildNetlist, terminalKey, type Netlist } from './netlist.js';
import {
  isL298n,
  L298N_DC_MODEL,
  L298N_BOARD_PROFILE,
  l298nControlLevels,
  l298nFailureMessage,
  l298nUnresolvedInputs,
  type L298nObservation,
  type L298nIterationState,
  type L298nOperatingPoint,
} from './models/l298n-dc-model.js';
import {
  createL298nInputDriveResolver,
  createL298nLogicSourceResolver,
  l298nArduinoSetupHighImpedance,
} from './models/l298n-input-network.js';
import {
  hasArduinoPwmProgram,
  holdDirectPwm,
  directWaveInterval,
  prepareL298nExternalSquareWaves,
  sampleArduinoPwmVoltage,
  sampleL298nExternalSquareVoltage,
  type L298nExternalSquareWaves,
} from './models/l298n-pwm-model.js';
import { GMIN, emitNumericalNodes, copyNumericalNode } from './numerical-shunt-power.js';
import { solveLinear } from './linear-system.js';
import { planCapacitorConstraints, recoverCapacitorCurrents } from './capacitor-constraints.js';
import {
  electricalModelFor,
  rawDisplayTerminalsAreOriginal,
  unsupportedElectricalComponents,
  validateElectricalTerminalContract,
} from './model-registry.js';
import {
  ledBrightnessPercent,
  sevenSegmentProfileHasOriginalDefinition,
  type LedJunctionProfile,
} from './led-model.js';
import { rawDisplayIdentityIsOriginal } from './model-identity.js';
import { type DcStampContext, type IterativeDcStampContext } from './models/device-model.js';
import {
  createTmp36DcDevice,
  TMP36_DEVICE_MODEL,
  type Tmp36State,
  type Tmp36Observation,
} from './models/tmp36-dc-model.js';
import {
  createSoilMoistureDevice,
  SOIL_MOISTURE_MODEL,
  type SoilObservation,
} from './models/soil-moisture-model.js';
import {
  createPirSensorDevices,
  evaluatePirSensorDevices,
  initialPirSensorStates,
  observePirSensorDevices,
  PIR_SENSOR_MODEL,
  stampPirSensorDevices,
  type PirSensorObservation,
} from './models/pir-sensor-model.js';
import {
  hcSr04ElectricalBranch,
  isHcSr04,
  type HcSr04RuntimeState,
} from './models/hc-sr04-runtime.js';
import {
  isPingUltrasonic,
  pingUltrasonicElectricalBranch,
  type PingUltrasonicRuntimeState,
} from './models/ping-ultrasonic-runtime.js';
import {
  isServoMotor,
  servoShaftDegrees,
  type ServoMotorRuntimeState,
} from './models/servo-runtime.js';
import {
  createLinearDcDevice,
  isAnySourceDevice,
  isFunctionGeneratorDevice,
  isMultimeterDcCurrentDevice,
  isMultimeterResistanceDevice,
  isMultimeterDcVoltageDevice,
  isOscilloscopeDevice,
  isRegulatedPowerSupplyDevice,
  isResistorDevice,
  RESISTOR_DEVICE_MODEL,
  resistorDeviceModelHasOriginalDefinition,
  nextRegulatedPowerSupplyMode,
  observeRegulatedPowerSupply,
  regulatedPowerSupplyStampForMode,
  MULTIMETER_DC_CURRENT_FUSE_I2T_LIMIT_AMP_SQUARED_SECOND,
  MULTIMETER_DC_CURRENT_FUSE_RATING_AMP,
  type LinearDcObservation,
} from './models/linear-dc-models.js';
import {
  regulatedPowerSupplyValidationMessage,
  type RegulatedPowerSupplyMode,
} from './models/regulated-power-supply-model.js';
import {
  oscilloscopeSettings,
  oscilloscopeValidationMessage,
  signalGeneratorSettings,
  signalGeneratorNormalizedWave,
  signalGeneratorValidationMessage,
  signalGeneratorVoltageAt,
  type SignalGeneratorWaveform,
  type SignalGeneratorSettings,
} from './models/signal-generator-model.js';
import {
  nonlinearBranchKey,
  nonlinearDcBranchesForComponent,
  nonlinearSegmentAt,
  nonlinearSegmentIndex,
  type NonlinearDcBranch,
} from './models/nonlinear-dc-models.js';
import {
  createNpnDcDevice,
  NPN_DEVICE_MODEL,
  type NpnIterationState,
  type NpnObservation,
  type NpnOperatingPoint,
} from './models/npn-dc-model.js';
import {
  createPnpDcDevice,
  PNP_DEVICE_MODEL,
  type PnpIterationState,
  type PnpOperatingPoint,
} from './models/pnp-dc-model.js';
import {
  capacitorCompanion,
  capacitorParameters,
  capacitorPropertyError,
  isElectrolyticCapacitor,
  observeCapacitor,
  type CapacitorTransientState,
  type MultimeterFuseTransientStateEntry,
  type ThermalTransientStateEntry,
} from './models/capacitor-transient-model.js';
import {
  advanceThermalState,
  thermalProfileFor,
  thermalProfileKey,
} from './models/thermal-transient-model.js';
import {
  advanceIncandescentLampThermalState,
  incandescentLampBrightnessPercent,
  incandescentLampFilamentState,
  incandescentLampResistanceOhm,
  INCANDESCENT_LAMP_PROFILE,
  type IncandescentLampFilamentState,
} from './models/incandescent-lamp-model.js';
import {
  resolveBrushedMotorProfileSelection,
  type BrushedMotorAssemblyProfile,
} from './models/brushed-motor-profiles.js';
import {
  advanceBrushedMotorTransientState,
  brushedMotorCompanion,
  motorStampNeedsUpdate,
  brushedMotorTransientStateIsCompatible,
  createBrushedMotorTransientState,
  observeBrushedMotorTransientState,
  prepareBrushedMotorExternalShaft,
  type BrushedMotorExternalShaftResult,
  type BrushedMotorExternalShaftState,
  type BrushedMotorObservation,
  type BrushedMotorStepInput,
  type BrushedMotorStepResult,
  type BrushedMotorTransientStateEntry,
} from './models/brushed-motor-transient-model.js';
import {
  observeActivePiezo,
  piezoDcResistanceOhm,
  piezoOperatingMode,
  piezoTransducerProfile,
  type PiezoDriveState,
  type PiezoOperatingMode,
} from './models/piezo-audio-model.js';

export { sourceInternalResistanceOhm } from './models/linear-dc-models.js';

export type DiagnosticCode =
  | 'l298n_logic_supply'
  | 'temperature_sensor_power'
  | 'temperature_sensor_load'
  | 'temperature_sensor_backfeed'
  | 'circuit_ok'
  | 'no_source'
  | 'open_circuit'
  | 'short_circuit'
  | 'invalid_property'
  | 'invalid_terminal_contract'
  | 'conflicting_sources'
  | 'reverse_polarity'
  | 'resistor_near_limit'
  | 'resistor_overload'
  | 'source_overload'
  | 'regulated_supply_reverse_current'
  | 'multimeter_overload'
  | 'multimeter_fuse_blown'
  | 'multimeter_powered_resistance'
  | 'diode_near_limit'
  | 'diode_overcurrent'
  | 'diode_reverse_breakdown'
  | 'led_near_limit'
  | 'led_overcurrent'
  | 'led_burnout'
  | 'lamp_overvoltage'
  | 'lamp_burnout'
  | 'transistor_reverse_bias'
  | 'transistor_overcurrent'
  | 'capacitor_reverse_polarity'
  | 'capacitor_overvoltage'
  | 'piezo_reverse_polarity'
  | 'piezo_overvoltage'
  | 'motor_overvoltage'
  | 'motor_stalled'
  | 'component_failed'
  | 'arduino_program_compile_error'
  | 'arduino_arithmetic_error'
  | 'arduino_program_unsupported'
  | 'arduino_statement_budget_exceeded'
  | 'arduino_loop_advance_budget_exceeded'
  | 'arduino_feedback_nonconvergent'
  | 'unsupported_component'
  | 'unsupported_topology'
  | 'numerical_instability'
  | 'nonconvergent_topology';
export type DiagnosticSeverity = 'info' | 'warning' | 'error';
export type SimulationSolveStatus = 'solved' | 'invalid' | 'unsupported' | 'nonconvergent';
export type DeviceHealth =
  | 'normal'
  | 'warning'
  | 'overheated'
  | 'failed_open'
  | 'failed_short'
  | 'stalled'
  | 'overvoltage'
  | 'reverse_damaged';
export type DamageState = 'none' | 'destructive_preview' | 'failed';
export type PresentationState = 'normal' | 'warning' | 'destructive' | 'failed' | 'stalled';

export interface Diagnostic {
  readonly code: DiagnosticCode;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
  readonly componentIds?: readonly string[];
  readonly wireIds?: readonly string[];
  readonly netIds?: readonly string[];
  readonly suggestedAction?: string;
  readonly anchors?: readonly DiagnosticAnchor[];
}

export interface DiagnosticAnchor {
  readonly kind: 'component' | 'wire' | 'net';
  readonly id: string;
}

export interface ComponentResult {
  readonly sensorMoisturePercent?: number;
  readonly sensorResistanceOhm?: number;
  readonly sensorTemperatureCelsius?: number;
  readonly sensorMotionDetected?: boolean;
  readonly sensorPowerState?: Tmp36Observation['sensorPowerState'];
  readonly sensorOutputRegion?:
    | Tmp36Observation['sensorOutputRegion']
    | SoilObservation['sensorOutputRegion']
    | PirSensorObservation['sensorOutputRegion'];
  readonly sensorOutputVoltageVolt?: number;
  readonly sensorSupplyVoltageVolt?: number;
  readonly sensorOutputCurrentAmp?: number;
  readonly servoAngleDegrees?: number;
  readonly servoShaftAngleDegrees?: number;
  readonly componentId: string;
  readonly voltageDrop: number;
  readonly current: number;
  readonly terminalVoltages: Readonly<Partial<Record<Terminal, number>>>;
  /** Positive values enter the component through the named physical terminal. */
  readonly terminalCurrents?: Readonly<Partial<Record<Terminal, number>>>;
  readonly voltageConstraintResidual?: number;
  readonly power?: number;
  readonly brightness?: number;
  readonly branchCurrents?: Readonly<Record<string, number>>;
  readonly branchBrightness?: Readonly<Record<string, number>>;
  readonly continuousCurrentLimitAmp?: number;
  readonly destructiveCurrentLimitAmp?: number;
  readonly reverseVoltageLimitVolt?: number;
  /** Calculated DC junction state for an ordinary diode or two-terminal LED. */
  readonly junctionState?:
    'conducting' | 'forward_blocking' | 'reverse_blocking' | 'reverse_breakdown';
  readonly lit?: boolean;
  readonly energized?: boolean;
  readonly currentUtilizationPercent?: number;
  readonly powerUtilizationPercent?: number;
  readonly stressState?: 'normal' | 'warning' | 'overcurrent' | 'overvoltage' | 'burned';
  /** Physical state returned by the model; it is not a solver failure status. */
  readonly deviceHealth?: DeviceHealth;
  /** Static DC currently reports a preview; accumulated failure starts with transient analysis. */
  readonly damageState?: DamageState;
  /** Minimal on-component visual selected from calculated observations. */
  readonly presentationState?: PresentationState;
  /** Effective series resistance used to calculate source voltage sag. */
  readonly internalResistanceOhm?: number;
  /** Heat dissipated inside the source at the current operating point. */
  readonly internalPower?: number;
  /** Difference between open-circuit EMF and loaded terminal voltage. */
  readonly voltageSag?: number;
  /** Whether a source delivers current, is idle, or is back-driven by another source. */
  readonly sourceOperatingMode?: 'delivering' | 'idle' | 'absorbing';
  readonly regulatedOutputEnabled?: boolean;
  readonly regulationMode?: RegulatedPowerSupplyMode;
  readonly voltageSetpointVolt?: number;
  readonly currentLimitAmp?: number;
  readonly measurementMode?: 'dc-voltage' | 'dc-current' | 'resistance';
  readonly measuredValue?: number;
  readonly measurementUnit?: 'V' | 'A' | 'Ω';
  readonly meterInputResistanceOhm?: number;
  readonly meterShuntResistanceOhm?: number;
  readonly meterBurdenVoltageVolt?: number;
  readonly meterFuseRatingAmp?: number;
  readonly meterFuseState?: 'intact' | 'blown';
  readonly meterOverload?: boolean;
  readonly meterTestVoltageVolt?: number;
  readonly meterTestCurrentAmp?: number;
  readonly meterResistanceRangeOhm?: number;
  readonly meterOpenCircuit?: boolean;
  readonly meterExternalPowerPresent?: boolean;
  readonly signalWaveform?: SignalGeneratorWaveform;
  readonly signalFrequencyHz?: number;
  readonly signalAmplitudeVpp?: number;
  readonly signalOffsetVolt?: number;
  readonly signalOutputEnabled?: boolean;
  readonly signalInstantaneousVolt?: number;
  readonly oscilloscopeInputResistanceOhm?: number;
  readonly oscilloscopeInputVoltageVolt?: number;
  readonly oscilloscopeVoltsPerDivision?: number;
  readonly oscilloscopeTimePerDivisionMs?: number;
  readonly oscilloscopeTriggerLevelVolt?: number;
  readonly oscilloscopeFrequencyHz?: number;
  readonly oscilloscopeAmplitudeVpp?: number;
  readonly oscilloscopeTrace?: readonly {
    readonly timeMs: number;
    readonly voltageVolt: number;
  }[];
  readonly operatingRegion?: 'cutoff' | 'active' | 'saturation' | 'ohmic';
  readonly baseCurrent?: number;
  readonly collectorCurrent?: number;
  readonly emitterCurrent?: number;
  readonly currentGain?: number;
  readonly effectiveCurrentGain?: number;
  readonly earlyVoltage?: number;
  readonly maxCollectorCurrent?: number;
  readonly maxPower?: number;
  readonly frequencyHz?: number;
  readonly soundLevel?: number;
  readonly piezoMode?: PiezoOperatingMode;
  readonly piezoDriveState?: PiezoDriveState;
  readonly speedPercent?: number;
  readonly direction?: 'clockwise' | 'counterclockwise' | 'stopped';
  readonly motorRpm?: number;
  readonly outputRpm?: number;
  /** Mechanical ERM vibration rate; absolute rotor turns per second. */
  readonly vibrationFrequencyHz?: number;
  /** Calculated case acceleration relative to standard gravity. */
  readonly vibrationAccelerationG?: number;
  /** Normalised vibration strength at the vendor reference point. */
  readonly vibrationLevelPercent?: number;
  readonly motorAngularPhaseRadian?: number;
  readonly motorOperatingMode?:
    'stopped' | 'starting' | 'running' | 'coasting' | 'reversing' | 'stalled' | 'failed';
  readonly electromagneticTorqueNewtonMeter?: number;
  readonly outputTorqueNewtonMeter?: number;
  readonly outputLoadTorqueNewtonMeter?: number;
  readonly transmissionEfficiency?: number;
  readonly copperLossWatt?: number;
  readonly motorMechanicalPowerWatt?: number;
  readonly outputMechanicalPowerWatt?: number;
  readonly operatingVoltageMinVolt?: number;
  readonly operatingVoltageMaxVolt?: number;
  readonly startingVoltageMinVolt?: number;
  readonly motorVoltageState?: 'below_range' | 'normal' | 'overvoltage';
  readonly windingFailureMode?: 'none' | 'winding_open';
  readonly capacitanceFarad?: number;
  readonly chargeCoulomb?: number;
  readonly storedEnergyJoule?: number;
  readonly voltageRatingVolt?: number;
  readonly temperatureCelsius?: number;
  readonly thermalLoadPercent?: number;
  readonly accumulatedDamagePercent?: number;
  readonly effectiveResistanceOhm?: number;
  readonly illuminanceLux?: number;
  readonly ratedVoltageVolt?: number;
  readonly ratedCurrentAmp?: number;
  readonly ratedPowerWatt?: number;
  readonly voltageUtilizationPercent?: number;
  readonly filamentState?: IncandescentLampFilamentState;
}

export interface NodeResult {
  readonly id: string;
  readonly voltage: number;
  readonly terminals: readonly string[];
}

export interface SolveResult {
  readonly solved: boolean;
  readonly status: SimulationSolveStatus;
  readonly current: number;
  readonly components: readonly ComponentResult[];
  readonly nodes: readonly NodeResult[];
  readonly diagnostics: readonly Diagnostic[];
  readonly iterations: number;
  readonly numericalResidual: number;
  readonly numericalTolerance: number;
  readonly transientState?: CapacitorTransientState;
  readonly controllerState?: ArduinoControllerState;
  readonly transientAnalysis?: {
    readonly acceptedSteps: number;
    readonly rejectedSteps: number;
    readonly minStepMs: number;
    readonly maxStepMs: number;
  };
}

export interface ArduinoControllerState {
  readonly version: 1;
  readonly simulationTimeMs: number;
  readonly boards: readonly {
    readonly componentId: string;
    readonly runtime: ArduinoRuntimeState;
  }[];
}

export interface SolveOptions {
  readonly simulationTimeMs?: number;
  readonly transientState?: CapacitorTransientState;
  readonly controllerState?: ArduinoControllerState;
}

/** Capacitor-voltage and motor-current continuity in zero-duration event frames. */
export const ELECTRICAL_EVENT_FRAME_VERSION = 2;

interface ArduinoAlgebraicPoint {
  readonly solution: number[];
  readonly matrix: number[][];
  readonly rhs: number[];
  readonly diodeStates: ReadonlyMap<string, boolean>;
  readonly diodeSegments: ReadonlyMap<string, number>;
  readonly iterations: number;
  readonly template?: ArduinoElectricalTemplate;
}

type ArduinoElectricalFields = Pick<
  ComponentResult,
  | 'componentId'
  | 'voltageDrop'
  | 'current'
  | 'terminalVoltages'
  | 'terminalCurrents'
  | 'power'
  | 'brightness'
  | 'branchCurrents'
  | 'branchBrightness'
  | 'continuousCurrentLimitAmp'
  | 'destructiveCurrentLimitAmp'
  | 'reverseVoltageLimitVolt'
  | 'junctionState'
  | 'currentUtilizationPercent'
  | 'powerUtilizationPercent'
>;

interface ArduinoElectricalInput {
  readonly voltageDrop: number;
  readonly device: ReturnType<typeof createLinearDcDevice>;
  readonly branches: readonly {
    readonly branch: NonlinearDcBranch;
    readonly current: number;
    readonly voltageDrop: number;
  }[];
}

interface ArduinoElectricalTemplate {
  readonly components: readonly {
    readonly fields: ArduinoElectricalFields;
    readonly indicators: Pick<ComponentResult, 'lit' | 'energized'>;
    readonly input: ArduinoElectricalInput;
  }[];
  readonly nodes: readonly NodeResult[];
  readonly sourceCurrents: readonly number[];
  readonly rawSevenSegmentDiagnostics?: readonly Diagnostic[];
}

export function rawDisplayElectricalDefinitionIsOriginal(): boolean {
  return (
    sevenSegmentProfileHasOriginalDefinition() &&
    rawDisplayIdentityIsOriginal() &&
    rawDisplayTerminalsAreOriginal()
  );
}

interface ArduinoOperatingPointSlot {
  readonly key: readonly unknown[];
  point?: ArduinoAlgebraicPoint;
}

/** Both graphs are private structured clones of already admitted circuit documents. */
function sameOrderedElectricalDocument(left: ElectronicsDocument, right: ElectronicsDocument) {
  const leftToRight = new Map<object, object>();
  const seenRight = new Set<object>();
  const matches = (a: unknown, b: unknown): boolean => {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    if (leftToRight.has(a)) return leftToRight.get(a) === b;
    if (seenRight.has(b)) return false;
    leftToRight.set(a, b);
    seenRight.add(b);
    const keys = Reflect.ownKeys(a);
    const otherKeys = Reflect.ownKeys(b);
    if (keys.length !== otherKeys.length) return false;
    const aRecord = a as Readonly<Record<PropertyKey, unknown>>;
    const bRecord = b as Readonly<Record<PropertyKey, unknown>>;
    return keys.every(
      (key, index) => key === otherKeys[index] && matches(aRecord[key], bRecord[key]),
    );
  };
  return matches(left, right);
}

interface ArduinoElectricalTemplateRetention {
  load(document: ElectronicsDocument): readonly ArduinoOperatingPointSlot[];
  save(document: ElectronicsDocument, slots: readonly ArduinoOperatingPointSlot[]): void;
  clear(): void;
}

const electricalTemplateOwnerBrand = Symbol('electrical-template-owner');
export interface ArduinoElectricalTemplateOwner {
  readonly [electricalTemplateOwnerBrand]: true;
  dispose(): void;
}
const electricalTemplateOwners = new WeakMap<
  ArduinoElectricalTemplateOwner,
  ArduinoElectricalTemplateRetention
>();

/** The owner exposes revocation only. Solves and retained slots remain private to this module. */
export function createArduinoElectricalTemplateOwner(): ArduinoElectricalTemplateOwner {
  let previous:
    { document: ElectronicsDocument; slots: readonly ArduinoOperatingPointSlot[] } | undefined;
  let disposed = false;
  const owner: ArduinoElectricalTemplateOwner = Object.freeze({
    [electricalTemplateOwnerBrand]: true as const,
    dispose() {
      previous = undefined;
      disposed = true;
      electricalTemplateOwners.delete(owner);
    },
  });
  electricalTemplateOwners.set(owner, {
    load(document) {
      if (previous && sameOrderedElectricalDocument(previous.document, document))
        return previous.slots;
      previous = undefined;
      return [];
    },
    save(document, slots) {
      if (!disposed) previous = slots.length > 0 ? { document, slots } : undefined;
    },
    clear() {
      previous = undefined;
    },
  });
  return owner;
}

/** Only a completed electrical template can leave a request's local algebra slots. */
export function createArduinoOperatingPointReuse(owner?: ArduinoElectricalTemplateOwner) {
  let retention = owner && electricalTemplateOwners.get(owner);
  let previousDocument: ElectronicsDocument | undefined;
  let eligible = false;
  let hasSevenSegment = false;
  const slots: ArduinoOperatingPointSlot[] = [];
  const lookup = (
    document: ElectronicsDocument,
    branches: readonly (ReturnType<typeof arduinoOutputBranchesFromSnapshot>[number] & {
      readonly component: SchematicComponent;
    })[],
    snapshots: ReadonlyMap<string, ArduinoRuntimeSnapshot>,
    failedIds: ReadonlySet<string>,
  ): ArduinoOperatingPointSlot | undefined => {
    if (previousDocument !== document) {
      previousDocument = document;
      slots.length = 0;
      // Slot wrappers and quality owners are per request.
      if (retention) slots.push(...retention.load(document).map((slot) => ({ ...slot })));
      hasSevenSegment = document.components.some((component) => component.kind === 'seven-segment');
      eligible = document.components.every((component) => {
        const model = electricalModelFor(component);
        return (
          model.support === 'supported' &&
          model.version === 1 &&
          ((model.profileVersion === 1 &&
            ((model.id === 'arduino-uno' &&
              model.profileId === 'arduino-uno-r3' &&
              isArduinoUno(component)) ||
              (model.id === 'resistor' &&
                model.profileId === 'axial-resistor' &&
                component.kind === 'resistor') ||
              (model.id === 'ordinary-led' &&
                model.profileId === 'generic-red-led' &&
                component.kind === 'led'))) ||
            (model.id === 'seven-segment' &&
              model.profileId === 'single-digit-seven-segment-10pin' &&
              model.profileVersion === 2 &&
              component.componentTypeId === 'seven-segment-display' &&
              component.kind === 'seven-segment'))
        );
      });
    }
    if (
      !eligible ||
      (hasSevenSegment && !rawDisplayElectricalDefinitionIsOriginal()) ||
      [...snapshots.values()].some((snapshot) => snapshot.diagnostics.length > 0)
    ) {
      slots.length = 0;
      return undefined;
    }
    const key: unknown[] = [failedIds.size, ...failedIds, branches.length];
    for (const branch of branches)
      key.push(
        branch.component.id,
        branch.id,
        branch.terminal,
        branch.ground,
        branch.targetVoltage,
        branch.resistanceOhm,
      );
    key.push(snapshots.size);
    for (const [id, snapshot] of snapshots) {
      key.push(id, snapshot.pinModes.size);
      for (const [terminal, mode] of snapshot.pinModes) key.push(terminal, mode);
      key.push(snapshot.tones.size);
      for (const [terminal, tone] of snapshot.tones)
        key.push(terminal, tone.terminal, tone.frequencyHz, tone.source);
    }
    const index = slots.findIndex(
      (entry) =>
        key.length === entry.key.length &&
        key.every((value, offset) => Object.is(value, entry.key[offset])),
    );
    const slot = index < 0 ? { key } : slots.splice(index, 1)[0]!;
    // Recurring GPIO combinations may reuse exact algebra only. A fixed bound
    // also limits memory when independent ports generate many distinct states.
    slots.unshift(slot);
    if (slots.length > 32) slots.pop();
    return slot;
  };
  return Object.assign(lookup, {
    retainTemplates() {
      if (previousDocument)
        retention?.save(
          previousDocument,
          slots.filter((slot) => slot.point?.template),
        );
    },
    revokeTemplates() {
      if (!retention) return;
      retention.clear();
      retention = undefined;
      slots.length = 0;
      previousDocument = undefined;
    },
  });
}

type ArduinoOperatingPointReuse = ReturnType<typeof createArduinoOperatingPointReuse>;

type QualityDictionary = Readonly<Record<string, number | undefined>>;
const qualityAccessor = Symbol('quality-accessor');
const qualityDictionaryFields = [
  'terminalVoltages',
  'terminalCurrents',
  'branchCurrents',
  'branchBrightness',
] as const;
interface ArduinoQualityLayoutState {
  readonly layouts: WeakMap<object, readonly string[]>;
  readonly components: ComponentResult[];
  readonly records: (QualityDictionary | undefined)[];
  receipt?: object;
  result?: SolveResult;
  document?: ElectronicsDocument;
  componentArray?: SolveResult['components'];
  nodes?: SolveResult['nodes'];
  controller?: SolveResult['controllerState'];
  transient?: SolveResult['transientState'];
  analysis?: SolveResult['transientAnalysis'];
}
const arduinoQualityOwners = new WeakMap<ArduinoOperatingPointReuse, object>();
const arduinoQualityLayouts = new WeakMap<object, ArduinoQualityLayoutState>();
const arduinoQualityReceipts = new WeakMap<object, ArduinoQualityLayoutState>();

function clearArduinoQualityCapture(state: ArduinoQualityLayoutState): void {
  state.components.length = 0;
  state.records.length = 0;
  delete state.result;
  delete state.document;
  delete state.componentArray;
  delete state.nodes;
  delete state.controller;
  delete state.transient;
  delete state.analysis;
}

/** Package internal. The owned scheduler alone enables this after AST admission. */
export function createArduinoQualityLayoutOwner(
  operatingPoint: ArduinoOperatingPointReuse,
  checkpoint?: { readonly document: ElectronicsDocument; readonly compiled: object },
) {
  const owner = {};
  arduinoQualityOwners.set(operatingPoint, owner);
  if (checkpoint) checkpointBindings.set(owner, checkpoint);
  arduinoQualityLayouts.set(owner, { layouts: new WeakMap(), components: [], records: [] });
  return {
    owner,
    dispose() {
      const state = arduinoQualityLayouts.get(owner);
      if (state?.receipt) arduinoQualityReceipts.delete(state.receipt);
      if (state) clearArduinoQualityCapture(state);
      arduinoQualityLayouts.delete(owner);
      checkpointBindings.delete(owner);
      if (arduinoQualityOwners.get(operatingPoint) === owner)
        arduinoQualityOwners.delete(operatingPoint);
    },
  };
}

function retainArduinoQualityLayouts(
  operatingPoint: ArduinoOperatingPointReuse | undefined,
  fields: ArduinoElectricalFields,
): void {
  const owner = operatingPoint && arduinoQualityOwners.get(operatingPoint);
  const layouts = owner && arduinoQualityLayouts.get(owner)?.layouts;
  if (!layouts) return;
  // Only called at the actual template producer/retention sites. Freezing an
  // arbitrary public record never grants it this construction provenance.
  for (const key of qualityDictionaryFields) {
    const record = fields[key];
    if (record && !layouts.has(record)) layouts.set(record, Object.freeze(Object.keys(record)));
  }
}

function issueArduinoQualityReceipt(
  result: SolveResult,
  operatingPoint: ArduinoOperatingPointReuse | undefined,
  document: ElectronicsDocument,
): SolveResult {
  const owner = operatingPoint && arduinoQualityOwners.get(operatingPoint);
  const layouts = owner && arduinoQualityLayouts.get(owner);
  if (layouts) {
    if (layouts.receipt) arduinoQualityReceipts.delete(layouts.receipt);
    const receipt = {};
    layouts.receipt = receipt;
    clearArduinoQualityCapture(layouts);
    layouts.result = result;
    layouts.document = document;
    layouts.componentArray = result.components;
    layouts.nodes = result.nodes;
    layouts.controller = result.controllerState;
    layouts.transient = result.transientState;
    layouts.analysis = result.transientAnalysis;
    for (const component of result.components) {
      layouts.components.push(component);
      for (const key of qualityDictionaryFields) layouts.records.push(component[key]);
    }
    arduinoQualityReceipts.set(receipt, layouts);
  }
  return result;
}

/** Consume the actual immediately returned frame once, before reading its data. */
export function takeArduinoQualityReceipt(
  owner: object,
  result: SolveResult,
  document: ElectronicsDocument,
): object | undefined {
  const state = arduinoQualityLayouts.get(owner);
  const receipt = state?.receipt;
  if (state) delete state.receipt;
  const issued = receipt && arduinoQualityReceipts.get(receipt);
  if (!issued) return undefined;
  if (issued.result !== result || issued.document !== document) {
    arduinoQualityReceipts.delete(receipt!);
    clearArduinoQualityCapture(issued);
    return undefined;
  }
  const data = (object: object, key: PropertyKey) => {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    return descriptor ? ('value' in descriptor ? descriptor.value : qualityAccessor) : undefined;
  };
  let matches =
    data(result, 'components') === issued.componentArray &&
    data(result, 'nodes') === issued.nodes &&
    data(result, 'controllerState') === issued.controller &&
    data(result, 'transientState') === issued.transient &&
    data(result, 'transientAnalysis') === issued.analysis;
  // These containers were constructed by this solver. Compare identities before
  // inspecting replacements, including accessors and Proxy dictionaries.
  const components = data(result, 'components') as SolveResult['components'] | undefined;
  matches = matches && components?.length === issued.components.length;
  for (let index = 0; matches && index < issued.components.length; index++) {
    const component = issued.components[index]!;
    matches = data(components!, index) === component;
    for (let field = 0; matches && field < qualityDictionaryFields.length; field++)
      matches =
        data(component, qualityDictionaryFields[field]!) ===
        issued.records[index * qualityDictionaryFields.length + field];
  }
  clearArduinoQualityCapture(issued);
  if (matches) return receipt;
  arduinoQualityReceipts.delete(receipt!);
  return undefined;
}

export function arduinoQualityDictionaryKeys(
  receipt: object,
  record: object,
): readonly string[] | undefined {
  return arduinoQualityReceipts.get(receipt)?.layouts.get(record);
}

export function releaseArduinoQualityReceipt(receipt: object): void {
  arduinoQualityReceipts.delete(receipt);
}

export interface ArduinoThermalEpoch {
  readonly componentId: string;
  readonly atMicroseconds: number;
  readonly temperatureCelsius: number;
  readonly accumulatedDamage: number;
  readonly loadRatio: number;
}

/** Bound of the first native TT coupling profile, shared with its canonical scheduler. */
export const TT_NATIVE_DRIVE_MAX_INTERVAL_US = 500;

type ExternalShaftInput = {
  readonly winding: BrushedMotorExternalShaftState;
  readonly toMicroseconds: number;
  readonly angularVelocityRadPerSecond: number;
};

type ExternalShaftStep = {
  readonly winding: BrushedMotorExternalShaftState;
  readonly prepared: ReturnType<typeof prepareBrushedMotorExternalShaft> | undefined;
  readonly record: (voltageVolt: number, transition: BrushedMotorExternalShaftResult) => void;
};

interface InternalSolveOptions extends SolveOptions {
  readonly externalShaft?: ExternalShaftStep | undefined;
  readonly operatingPointReuse?: ArduinoOperatingPointReuse | undefined;
  readonly preparation?: CircuitSolvePreparation | undefined;
  readonly transientStepSeconds?: number;
  readonly capacitorPreviousVoltageById?: Readonly<Record<string, number>>;
  readonly bjtPreviousRegionById?: Readonly<Record<string, 'cutoff' | 'active' | 'saturation'>>;
  readonly motorPreviousStateById?: Readonly<Record<string, BrushedMotorTransientStateEntry>>;
  readonly lampTemperatureById?: Readonly<Record<string, number>>;
  readonly failedComponentIds?: ReadonlySet<string>;
  readonly meterFuseBlownById?: Readonly<Record<string, boolean>>;
  readonly suppressOscilloscopeTrace?: boolean;
  readonly arduinoInputVoltagesById?: Readonly<Record<string, ArduinoTerminalVoltages>>;
  readonly arduinoRuntimeStateById?: Readonly<Record<string, ArduinoRuntimeState>>;
  /** Internal read-only electrical solve: never advances the controller. */
  readonly heldArduinoSnapshots?: ReadonlyMap<string, ArduinoRuntimeSnapshot> | undefined;
  readonly hcSr04RuntimeStateById?: ReadonlyMap<string, HcSr04RuntimeState> | undefined;
  readonly pingUltrasonicRuntimeStateById?:
    ReadonlyMap<string, PingUltrasonicRuntimeState> | undefined;
  readonly servoRuntimeStateById?: ReadonlyMap<string, ServoMotorRuntimeState> | undefined;
  /** RC clock only: honour t=0/sub-ms horizons and allow zero-duration observation. */
  readonly clockedRcTransient?: boolean;
  readonly clockedArduinoInputs?: boolean | undefined;
  /** Held PWM input instant of the current canonical physical interval. */
  readonly l298nPwmSampleTimeMs?: number | undefined;
  readonly l298nExternalSquareSampleTimeMs?: number | undefined;
  readonly l298nExternalSquareWaves?: L298nExternalSquareWaves | undefined;
  readonly thermalEpochs?: ReadonlyMap<string, ArduinoThermalEpoch> | undefined;
  /** Algebraic event frame: preserve capacitor voltage, solve its instantaneous current. */
  readonly holdCapacitorVoltages?: boolean | undefined;
  /** Algebraic event frame: armature current and mechanical state cannot jump. */
  readonly holdMotorStates?: boolean | undefined;
  readonly heldStartFailures?: CapacitorTransientState['l298nStartFailures'];
}

/** Preserve filter order, including multiple entries with the same component ID. */
function branchesByComponent<T extends { readonly component: SchematicComponent }>(
  branches: readonly T[],
): ReadonlyMap<string, readonly T[]> {
  const grouped = new Map<string, T[]>();
  for (const branch of branches) {
    const existing = grouped.get(branch.component.id);
    if (existing) existing.push(branch);
    else grouped.set(branch.component.id, [branch]);
  }
  for (const entries of grouped.values()) Object.freeze(entries);
  return grouped;
}

/** Document-only routing; numeric observations and active branches are never retained. */
function prepareObservationRouting(
  document: ElectronicsDocument,
  netlist: Netlist,
  wiring?: ScanBank['wiring'],
) {
  const nonlinearComponents: SchematicComponent[] = [];
  const nonlinearBranches = document.components.flatMap((component) => {
    const branches = nonlinearDcBranchesForComponent(component);
    if (branches.length > 0) nonlinearComponents.push(component);
    return branches.map((branch) => Object.freeze(branch));
  });
  return Object.freeze({
    components: Object.freeze(
      document.components
        .filter((component) => component.kind !== 'wire')
        .map((component) => {
          const column = wiring?.columns.get(component.id);
          if (column) return Object.freeze({ component, ...column });
          const terminals = Object.freeze([...terminalsForComponent(component)]);
          return Object.freeze({
            component,
            terminals,
            nodes: Object.freeze(
              terminals.map((terminal) => netlist.nodeOf.get(terminalKey(component.id, terminal))),
            ),
          });
        }),
    ),
    nonlinearComponents: Object.freeze(nonlinearComponents),
    nonlinearBranches: Object.freeze(nonlinearBranches),
    nonlinearBranchesByComponent: branchesByComponent(nonlinearBranches),
    nonlinearBranchKeys: new Map(
      nonlinearBranches.map((branch) => [branch, nonlinearBranchKey(branch)] as const),
    ) as ReadonlyMap<NonlinearDcBranch, string>,
  });
}

/** Sample current wire connectivity without invoking or retaining device model callbacks. */
export function circuitTerminalNodes(
  document: ElectronicsDocument,
  netlist = buildNetlist(document),
) {
  return new Map(
    document.components.map(
      (component) =>
        [
          component.id,
          new Map(
            terminalsForComponent(component).map(
              (terminal) =>
                [terminal, netlist.nodeOf.get(terminalKey(component.id, terminal))] as const,
            ),
          ),
        ] as const,
    ),
  ) as ReadonlyMap<string, ReadonlyMap<Terminal, number | undefined>>;
}

/** One private scheduler advance. A different document always needs a new preparation. */
export function prepareCircuitSolve(
  document: ElectronicsDocument,
  privateScan = false,
  bank?: ScanBank,
  topology?: Netlist,
) {
  const ordered = [...document.components].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // Emitted numerical nodes publish their terminal lists. Keep those
  // arrays request-local when reusing an immutable routing table.
  const netlist = topology
    ? {
        ...topology,
        terminalsByNode: new Map(
          Array.from(
            topology.terminalsByNode,
            ([node, terminals]) => [node, [...terminals]] as const,
          ),
        ),
      }
    : buildNetlist(document);
  // Only the scheduler can supply the bank and immutable topology from a
  // verified private scan. Pin indices survive a wiper or switch edit, while
  // nonlinear stamps and every numerical reading still use the live document.
  let wiring: ScanBank['wiring'];
  if (privateScan && bank && topology) {
    if (bank.wiring?.topology !== topology) {
      const terminalNodes = circuitTerminalNodes(document, topology);
      const columns = new Map(
        document.components.map((component) => {
          const terminals = Object.freeze([...terminalsForComponent(component)]);
          const pins = terminalNodes.get(component.id)!;
          return [
            component.id,
            {
              terminals,
              nodes: Object.freeze(terminals.map((terminal) => pins.get(terminal))),
            },
          ] as const;
        }),
      );
      bank.wiring = { topology, terminalNodes, columns };
    }
    wiring = bank.wiring;
  }
  const preparation = Object.freeze({
    receipts: new WeakMap<SolveResult['nodes'], { key: string; point: SolveResult }>(),
    scanPoints:
      privateScan &&
      ordered.every((component) => {
        const model = electricalModelFor(component);
        if (component.kind === 'breadboard')
          return (
            model.id === 'breadboard-connectivity' &&
            model.version === 1 &&
            model.support === 'infrastructure'
          );
        return (
          model.support === 'supported' &&
          model.version === 1 &&
          [
            'arduino-uno',
            'ordinary-led',
            'resistor',
            'potentiometer',
            'momentary-button',
            'seven-segment',
            'npn-transistor',
          ].includes(model.id)
        );
      })
        ? new Map<string, SolveResult>()
        : undefined,
    netlist,
    l298nExternalSquareWaves: prepareL298nExternalSquareWaves(document, netlist.nodeOf),
    observationRouting: prepareObservationRouting(document, netlist, wiring),
    terminalNodes: wiring?.terminalNodes ?? circuitTerminalNodes(document, netlist),
    orderedCapacitors: ordered.filter(isElectrolyticCapacitor),
    orderedMotors: ordered.filter(isBrushedMotor),
    orderedLamps: ordered.filter((component) => component.kind === 'lamp'),
    orderedMultimeters: ordered.filter((component) => component.componentTypeId === 'multimeter'),
    orderedThermalComponents: ordered.filter((component) => thermalProfileFor(component) !== null),
    // Generator voltage and meter fuse/mode are materialised afresh in every solve.
    linearDevices: new Map(
      document.components.flatMap((component) =>
        component.componentTypeId === 'signal-generator' ||
        component.componentTypeId === 'multimeter'
          ? []
          : [[component.id, createLinearDcDevice(component)] as const],
      ),
    ) as ReadonlyMap<string, ReturnType<typeof createLinearDcDevice>>,
    tmp36Devices: document.components.flatMap((component) => {
      const device = createTmp36DcDevice(component);
      return device ? [device] : [];
    }),
    soilDevices: document.components.flatMap((component) => {
      const device = createSoilMoistureDevice(component);
      return device ? [device] : [];
    }),
    pirDevices: createPirSensorDevices(document.components),
    npnDevices: document.components.flatMap((component) => {
      const device = createNpnDcDevice(component);
      return device ? [device] : [];
    }),
    pnpDevices: document.components.flatMap((component) => {
      const device = createPnpDcDevice(component);
      return device ? [device] : [];
    }),
    arduinoProgramChecks: document.components.flatMap((component) => {
      if (!isArduinoUno(component)) return [];
      const source = component.stateProperties?.['arduinoSource'];
      return typeof source === 'string'
        ? [{ component, diagnostics: analyseArduinoSourceSupport(source) }]
        : [];
    }),
    invalid: document.components.flatMap((component) => {
      const message = propertyError(component);
      return message ? [{ component, message }] : [];
    }),
    invalidTerminalContracts: document.components.flatMap((component) => {
      const contract = validateElectricalTerminalContract(component);
      return contract.valid ? [] : [{ component, missing: contract.missing }];
    }),
    unsupported: unsupportedElectricalComponents(document.components),
  });
  // The scheduler owns an immutable document and replaces it for every applied input.
  // A scan cache is request-local and only valid for this very document.
  const prepared = {
    ...preparation,
    projection:
      bank && preparation.scanPoints ? createScanProjection(preparation, bank) : undefined,
  };
  return (source: ElectronicsDocument) => (source === document ? prepared : undefined);
}

type CircuitSolvePreparation = ReturnType<typeof prepareCircuitSolve>;

const CLOSED_RESISTANCE = 1e-4;
const LED_WARNING_RATIO = 0.8;
const SHORT_CIRCUIT_CURRENT_A = 5;
const FET_DEFAULT_THRESHOLD_VOLTAGE = 2;
const FET_DEFAULT_TRANSCONDUCTANCE_FACTOR = 0.05;
const FET_DEFAULT_MAX_DRAIN_CURRENT_A = 0.5;

const MULTIMETER_EXTERNAL_VOLTAGE_THRESHOLD_VOLT = 1e-3;
const TRANSIENT_TARGET_STEP_MS = 5;
const MOTOR_TRANSIENT_STEP_MS = 1;
const SWITCHED_BJT_TRANSIENT_STEP_MS = 1;
const TRANSIENT_MAX_STEP_MS = 100;
const TRANSIENT_MIN_STEP_MS = 0.01;
const SWITCHED_BJT_MIN_STEP_MS = 0.1;
const TRANSIENT_MAX_ACCEPTED_STEPS = 4_096;
const TRANSIENT_INITIAL_SAMPLE_MS = 1;
const TRANSIENT_ABSOLUTE_TOLERANCE_VOLT = 1e-5;
const TRANSIENT_RELATIVE_TOLERANCE = 5e-4;
const TRANSIENT_FAILURE_EVENT_STEP_MS = 0.001;

function damageObservationForStress(
  stressState: ComponentResult['stressState'],
): Pick<ComponentResult, 'deviceHealth' | 'damageState' | 'presentationState'> {
  switch (stressState) {
    case 'warning':
      return { deviceHealth: 'warning', damageState: 'none', presentationState: 'warning' };
    case 'overcurrent':
    case 'overvoltage':
      return {
        deviceHealth: 'warning',
        damageState: 'destructive_preview',
        presentationState: 'destructive',
      };
    case 'burned':
      // The current DC solver has no thermal clock. Preserve the visible danger
      // without falsely claiming that an accumulated, persistent failure has
      // already happened; MATH-4 promotes this preview to a real failed state.
      return {
        deviceHealth: 'overheated',
        damageState: 'destructive_preview',
        presentationState: 'destructive',
      };
    case 'normal':
    default:
      return { deviceHealth: 'normal', damageState: 'none', presentationState: 'normal' };
  }
}

function nonlinearBranchStress(
  branches: ArduinoElectricalInput['branches'],
  reverseBreakdown: boolean,
): ComponentResult['stressState'] {
  return branches.length === 0
    ? undefined
    : reverseBreakdown ||
        branches.some(({ branch, current }) => Math.abs(current) > branch.destructiveCurrentAmp)
      ? 'burned'
      : branches.some(({ branch, current }) => Math.abs(current) > branch.nominalCurrentAmp)
        ? 'overcurrent'
        : branches.some(
              ({ branch, current }) =>
                branch.nearLimitWarning &&
                Math.abs(current) >= branch.nominalCurrentAmp * LED_WARNING_RATIO,
            )
          ? 'warning'
          : 'normal';
}

function electricalNumericalQuality(
  solution: readonly number[],
  matrix: readonly (readonly number[])[] | null,
  rhs: readonly number[] | null,
) {
  // MNA creates dense rows and RHS entries, and solveLinear returns a dense solution.
  let numericalResidual = 0;
  if (matrix !== null) {
    for (let rowIndex = 0; rowIndex < matrix.length; rowIndex += 1) {
      const row = matrix[rowIndex]!;
      let product = 0;
      for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
        product += row[columnIndex]! * (solution[columnIndex] ?? 0);
      }
      numericalResidual = Math.max(numericalResidual, Math.abs(product - (rhs?.[rowIndex] ?? 0)));
    }
  }
  let numericalScale = 1;
  if (rhs !== null) {
    for (const value of rhs) numericalScale = Math.max(numericalScale, Math.abs(value));
  }
  for (const value of solution) numericalScale = Math.max(numericalScale, Math.abs(value));
  return { numericalResidual, numericalTolerance: 1e-9 * numericalScale };
}

function controllerObservation(
  snapshots: ReadonlyMap<string, ArduinoRuntimeSnapshot>,
  simulationTimeMs: number,
): ArduinoControllerState | undefined {
  return snapshots.size > 0
    ? {
        version: 1,
        simulationTimeMs,
        boards: [...snapshots]
          .map(([componentId, snapshot]) => ({ componentId, runtime: snapshot.state }))
          .sort((left, right) =>
            left.componentId < right.componentId
              ? -1
              : left.componentId > right.componentId
                ? 1
                : 0,
          ),
      }
    : undefined;
}

function circuitOkDiagnostic(totalSourceCurrent: number): Diagnostic {
  return {
    code: 'circuit_ok',
    severity: 'info',
    message: `DC-расчёт завершён. Ток источника ${(totalSourceCurrent * 1000).toFixed(2)} мА.`,
  };
}

function retainArduinoElectricalComponent(
  result: ComponentResult,
  input: ArduinoElectricalInput,
  operatingPoint: ArduinoOperatingPointReuse | undefined,
): ArduinoElectricalTemplate['components'][number] {
  const fields = Object.fromEntries(
    Object.entries(result).filter(([key]) =>
      [
        'componentId',
        'voltageDrop',
        'current',
        'terminalVoltages',
        'terminalCurrents',
        'power',
        'brightness',
        'branchCurrents',
        'branchBrightness',
        'continuousCurrentLimitAmp',
        'destructiveCurrentLimitAmp',
        'reverseVoltageLimitVolt',
        'junctionState',
        'currentUtilizationPercent',
        'powerUtilizationPercent',
      ].includes(key),
    ),
  ) as ArduinoElectricalFields;
  for (const key of [
    'terminalVoltages',
    'terminalCurrents',
    'branchCurrents',
    'branchBrightness',
  ] as const)
    if (fields[key]) Object.freeze(fields[key]);
  retainArduinoQualityLayouts(operatingPoint, fields);
  return Object.freeze({
    fields: Object.freeze(fields),
    indicators: Object.freeze({
      ...(Object.hasOwn(result, 'lit') ? { lit: result.lit } : {}),
      ...(Object.hasOwn(result, 'energized') ? { energized: result.energized } : {}),
    }),
    input: Object.freeze({ ...input, branches: Object.freeze(input.branches) }),
  });
}

function resultFromArduinoElectricalTemplate(
  point: ArduinoAlgebraicPoint,
  template: ArduinoElectricalTemplate,
  snapshots: ReadonlyMap<string, ArduinoRuntimeSnapshot>,
  simulationTimeMs: number,
): SolveResult | undefined {
  const { numericalResidual, numericalTolerance } = electricalNumericalQuality(
    point.solution,
    point.matrix,
    point.rhs,
  );
  if (!Number.isFinite(numericalResidual) || numericalResidual > numericalTolerance)
    return undefined;
  const components: ComponentResult[] = [];
  for (const { fields, indicators, input } of template.components) {
    const observation = input.device?.model.observe?.(input.device.instance as never, {
      voltageDrop: input.voltageDrop,
      current: 0,
    });
    if (observation && observation.diagnostics.length > 0) return undefined;
    const reverseBreakdown = input.branches.some(
      ({ branch, voltageDrop }) => voltageDrop < -branch.repetitivePeakReverseVoltage,
    );
    const stressState =
      observation?.stressState ?? nonlinearBranchStress(input.branches, reverseBreakdown);
    components.push({
      ...fields,
      ...(stressState === undefined
        ? {}
        : {
            stressState,
            ...(reverseBreakdown
              ? {
                  deviceHealth: 'reverse_damaged' as const,
                  damageState: 'destructive_preview' as const,
                  presentationState: 'destructive' as const,
                }
              : damageObservationForStress(stressState)),
          }),
      ...indicators,
    });
  }
  if (template.sourceCurrents.some((current) => Math.abs(current) > SHORT_CIRCUIT_CURRENT_A))
    return undefined;
  const totalSourceCurrent = Math.max(0, ...template.sourceCurrents.map(Math.abs));
  const controllerState = controllerObservation(snapshots, simulationTimeMs);
  return {
    solved: true,
    status: 'solved',
    current: roundCurrent(totalSourceCurrent),
    components,
    nodes: template.nodes,
    diagnostics: template.rawSevenSegmentDiagnostics
      ? structuredClone(template.rawSevenSegmentDiagnostics)
      : [circuitOkDiagnostic(totalSourceCurrent)].map(withDiagnosticAnchors),
    iterations: point.iterations,
    numericalResidual,
    numericalTolerance,
    ...(controllerState ? { controllerState } : {}),
  };
}

function isBrushedMotor(component: SchematicComponent): boolean {
  return (
    component.componentTypeId === 'dc-motor' ||
    component.componentTypeId === 'gearmotor' ||
    component.componentTypeId === 'vibration-motor'
  );
}

function brushedMotorProfile(component: SchematicComponent): BrushedMotorAssemblyProfile | null {
  const selection = resolveBrushedMotorProfileSelection(component);
  return selection.ok ? selection.profile : null;
}

function brushedMotorStepInput(
  component: SchematicComponent,
  voltageVolt: number,
  stepSeconds: number,
): BrushedMotorStepInput {
  return {
    voltageVolt,
    stepSeconds,
    outputLoadTorqueNewtonMeter: Number(
      component.stateProperties?.['outputLoadTorqueNewtonMeter'] ?? 0,
    ),
    shaftLocked: component.stateProperties?.['shaftLocked'] === true,
    ambientTemperatureCelsius: Number(
      component.stateProperties?.['ambientTemperatureCelsius'] ?? 25,
    ),
  };
}

function motorStateAfterResult(
  component: SchematicComponent,
  previousState: BrushedMotorTransientStateEntry,
  result: SolveResult,
  stepSeconds: number,
): BrushedMotorStepResult | null {
  const profile = brushedMotorProfile(component);
  const solved = result.components.find((entry) => entry.componentId === component.id);
  if (!profile || !solved) return null;
  return advanceBrushedMotorTransientState(
    profile,
    previousState,
    brushedMotorStepInput(component, solved.voltageDrop, stepSeconds),
  );
}

function advanceMotorStates(
  motors: readonly SchematicComponent[],
  previousById: Readonly<Record<string, BrushedMotorTransientStateEntry>>,
  result: SolveResult,
  stepSeconds: number,
): Record<string, BrushedMotorTransientStateEntry> {
  return Object.fromEntries(
    motors.map((component) => {
      const previous = previousById[component.id];
      if (!previous) throw new Error(`Missing transient motor state for ${component.id}`);
      const transition = motorStateAfterResult(component, previous, result, stepSeconds);
      return [component.id, transition?.state ?? previous];
    }),
  );
}

function motorComponentObservation(
  component: SchematicComponent,
  transition: BrushedMotorStepResult,
): Partial<ComponentResult> {
  const observation: BrushedMotorObservation = transition.observation;
  const profile = brushedMotorProfile(component);
  const referenceRpm =
    profile?.referencePoints.find((point) => point.voltageVolt === profile.fitReferenceVoltageVolt)
      ?.noLoadSpeedRpm ?? 1;
  const failed = observation.failureMode === 'winding_open';
  const stalled = observation.operatingMode === 'stalled';
  const absoluteVoltage = Math.abs(observation.voltageVolt);
  const minimumVoltage = profile?.operatingVoltageMin.value ?? 0;
  const maximumVoltage = profile?.operatingVoltageMax.value ?? Number.POSITIVE_INFINITY;
  const overvoltage = absoluteVoltage > maximumVoltage;
  const severeOvervoltage = absoluteVoltage >= maximumVoltage * 1.5;
  const belowRange = absoluteVoltage > 1e-6 && absoluteVoltage < minimumVoltage;
  const destructive = observation.thermalState === 'destructive' || severeOvervoltage;
  const warning = observation.thermalState === 'warning' || overvoltage;
  const vibrationRatio = Math.abs(observation.outputRpm) / referenceRpm;
  const vibrationAccelerationG =
    component.componentTypeId === 'vibration-motor'
      ? (profile?.ratedVibrationAccelerationG?.value ?? 0) * vibrationRatio * vibrationRatio
      : undefined;
  return {
    energized:
      !failed &&
      (Math.abs(observation.currentAmp) >= CURRENT_DEADBAND_AMP ||
        observation.direction !== 'stopped'),
    speedPercent: round(Math.min(100, (Math.abs(observation.motorRpm) / referenceRpm) * 100), 2),
    direction: observation.direction,
    motorRpm: round(observation.motorRpm, 3),
    outputRpm: round(observation.outputRpm, 3),
    ...(vibrationAccelerationG === undefined
      ? {}
      : {
          vibrationFrequencyHz: round(Math.abs(observation.outputRpm) / 60, 3),
          vibrationAccelerationG: round(vibrationAccelerationG, 4),
          vibrationLevelPercent: round(Math.min(100, vibrationRatio * vibrationRatio * 100), 2),
        }),
    motorAngularPhaseRadian: round(transition.state.motorAngularPhaseRadian, 12),
    motorOperatingMode: observation.operatingMode,
    electromagneticTorqueNewtonMeter: round(observation.electromagneticTorqueNewtonMeter, 12),
    outputTorqueNewtonMeter: round(observation.outputTorqueNewtonMeter, 12),
    outputLoadTorqueNewtonMeter: round(observation.outputLoadTorqueNewtonMeter, 12),
    transmissionEfficiency: round(observation.transmissionEfficiency, 6),
    copperLossWatt: round(observation.copperLossWatt, 12),
    motorMechanicalPowerWatt: round(observation.motorMechanicalPowerWatt, 12),
    outputMechanicalPowerWatt: round(observation.outputMechanicalPowerWatt, 12),
    operatingVoltageMinVolt: round(minimumVoltage, 3),
    operatingVoltageMaxVolt: round(maximumVoltage, 3),
    ...(profile?.startingVoltageMin === undefined
      ? {}
      : { startingVoltageMinVolt: round(profile.startingVoltageMin.value, 3) }),
    motorVoltageState: overvoltage ? 'overvoltage' : belowRange ? 'below_range' : 'normal',
    temperatureCelsius: round(observation.temperatureCelsius, 1),
    currentUtilizationPercent: round(observation.currentUtilization * 100, 2),
    accumulatedDamagePercent: round(observation.accumulatedDamage * 100, 2),
    windingFailureMode: observation.failureMode,
    stressState: failed
      ? 'burned'
      : overvoltage
        ? destructive
          ? 'overvoltage'
          : 'warning'
        : destructive || stalled
          ? 'overcurrent'
          : warning
            ? 'warning'
            : 'normal',
    deviceHealth: failed
      ? 'failed_open'
      : overvoltage
        ? 'overvoltage'
        : stalled
          ? 'stalled'
          : destructive
            ? 'overheated'
            : warning
              ? 'warning'
              : 'normal',
    damageState: failed ? 'failed' : destructive ? 'destructive_preview' : 'none',
    presentationState: failed
      ? 'failed'
      : stalled
        ? 'stalled'
        : destructive
          ? 'destructive'
          : warning
            ? 'warning'
            : 'normal',
  };
}

function formatReferenceMilliamp(currentAmp: number): string {
  const rounded = Math.round(Math.abs(currentAmp) * 10_000) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} mA`;
}

type TransistorOperatingRegion = 'cutoff' | 'active' | 'saturation' | 'ohmic';

type TransistorType = 'npn' | 'pnp' | 'fet';

interface FetTransistorModel {
  readonly transistorType: 'fet';
  readonly component: SchematicComponent;
  readonly gate: Terminal;
  readonly source: Terminal;
  readonly drain: Terminal;
  readonly thresholdVoltage: number;
  readonly transconductanceFactor: number;
  readonly maxDrainCurrent: number;
}

type TransistorModel = FetTransistorModel;

interface TransistorOperatingResult {
  readonly operatingRegion: TransistorOperatingRegion;
  readonly baseEmitterDrop: number;
  readonly collectorEmitterDrop: number;
  readonly baseCurrent: number;
  readonly collectorCurrent: number;
  readonly emitterCurrent: number;
  readonly currentGain: number;
  readonly maxCollectorCurrent: number;
  readonly power?: number;
  readonly effectiveCurrentGain?: number;
  readonly earlyVoltage?: number;
  readonly maxPower?: number;
  readonly currentUtilizationPercent?: number;
  readonly powerUtilizationPercent?: number;
  readonly stressState?: NpnObservation['stressState'];
  readonly terminalCurrents?: NpnObservation['terminalCurrents'];
  readonly diagnostics?: NpnObservation['diagnostics'];
}

function boundedProperty(
  component: SchematicComponent,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = Number(component.stateProperties?.[key] ?? fallback);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export function transistorTypeOf(component: SchematicComponent): TransistorType {
  const raw = String(component.stateProperties?.['transistorType'] ?? '').toLowerCase();
  if (raw === 'pnp' || raw === 'fet' || raw === 'npn') return raw;
  const typeId = component.componentTypeId ?? '';
  if (typeId.includes('pnp')) return 'pnp';
  if (typeId.includes('fet')) return 'fet';
  return 'npn';
}

function transistorModel(component: SchematicComponent): TransistorModel | null {
  if (component.kind !== 'transistor') return null;
  const transistorType = transistorTypeOf(component);
  // Versioned NPN/PNP devices use their dedicated iterative models below.
  // The compact legacy path remains only for the FET until its own slice.
  if (transistorType === 'npn' || transistorType === 'pnp') return null;
  return {
    transistorType,
    component,
    gate: 'gate',
    source: 'source',
    drain: 'drain',
    thresholdVoltage: boundedProperty(
      component,
      'thresholdVoltage',
      FET_DEFAULT_THRESHOLD_VOLTAGE,
      0.5,
      5,
    ),
    transconductanceFactor: boundedProperty(
      component,
      'transconductanceFactor',
      FET_DEFAULT_TRANSCONDUCTANCE_FACTOR,
      0.001,
      10,
    ),
    maxDrainCurrent: boundedProperty(
      component,
      'maxDrainCurrent',
      FET_DEFAULT_MAX_DRAIN_CURRENT_A,
      0.001,
      20,
    ),
  };
}

function ledBrightness(
  current: number,
  profile: Pick<LedJunctionProfile, 'nominalCurrentAmp' | 'brightnessExponent'>,
): number {
  return ledBrightnessPercent(current, profile);
}

type LogicalTerminal = 'a' | 'b' | 'wiper';

function logicalTerminal(component: SchematicComponent, terminal: LogicalTerminal): Terminal {
  const type = component.componentTypeId;
  if (!type) return terminal;
  if (type === 'soil-moisture-sensor') return terminal === 'a' ? 'signal' : 'gnd';
  if (type === 'temperature-sensor') return terminal === 'a' ? 'pin-2' : 'pin-3';
  if (type === 'signal-generator' || type === 'oscilloscope')
    return terminal === 'a' ? 'signal' : 'ground';
  if (component.kind === 'source' && type) {
    const positive = component.pinIds?.includes('BAT+') ? 'BAT+' : 'positive';
    const negative = component.pinIds?.includes('BAT-') ? 'BAT-' : 'negative';
    return terminal === 'a' ? positive : negative;
  }
  if (component.kind === 'resistor' || component.kind === 'photoresistor')
    return terminal === 'a' ? 'lead-1' : 'lead-2';
  if (component.kind === 'piezo') return terminal === 'a' ? 'positive' : 'negative';
  if (component.kind === 'led' || component.kind === 'diode') {
    return terminal === 'a' ? 'anode' : 'cathode';
  }
  if (component.kind === 'button') return terminal === 'a' ? 'SW-A1' : 'SW-B1';
  if (component.kind === 'switch') {
    if (terminal === 'a') return 'common';
    return switchSelectedTerminal(component);
  }
  if (component.kind === 'potentiometer') {
    if (terminal === 'wiper') return 'wiper';
    return terminal === 'a' ? 'terminal-1' : 'terminal-2';
  }
  if (component.kind === 'lamp') return terminal === 'a' ? 'L1' : 'L2';
  if (isBrushedMotor(component)) return terminal === 'a' ? 'positive' : 'negative';
  if (isElectrolyticCapacitor(component)) return terminal === 'a' ? 'positive' : 'negative';
  if (component.componentTypeId === 'multimeter') return terminal === 'a' ? 'v-ohm-ma' : 'com';
  return terminal;
}

// Bare holes and jumper terminals carry the node, without biasing it.
function isConductorKey(document: ElectronicsDocument, key: string) {
  return document.components.some(
    (c) =>
      (c.kind === 'breadboard' || c.kind === 'wire') &&
      key.startsWith(c.id + ':') &&
      terminalsForComponent(c).includes(key.slice(c.id.length + 1)),
  );
}

function isSimulated(component: SchematicComponent): boolean {
  return (
    component.componentTypeId === 'soil-moisture-sensor' ||
    component.componentTypeId === 'pir-sensor' ||
    component.componentTypeId === 'temperature-sensor' ||
    isArduinoUno(component) ||
    isL298n(component) ||
    isBrushedMotor(component) ||
    isElectrolyticCapacitor(component) ||
    component.componentTypeId === 'multimeter' ||
    component.componentTypeId === 'oscilloscope' ||
    !['breadboard', 'visual', 'wire'].includes(component.kind)
  );
}

/**
 * Presentation rounding for solved values. The default must stay far below the
 * verification tolerances in `simulation.ts` (1 µA KCL, 1 nV source voltage):
 * the quality check reads these rounded numbers, so rounding at 6 digits
 * leaked up to 0.5 µA per branch and rejected an eight-branch seven-segment
 * display as nonconvergent although the solve itself was exact.
 */
function round(value: number, digits = 12): number {
  const factor = 10 ** digits;
  const result = Math.round(value * factor) / factor;
  return Object.is(result, -0) ? 0 : result;
}

function signalGeneratorRisingTriggerPhase(
  settings: SignalGeneratorSettings,
  triggerLevelVolt: number,
): number | null {
  if (!settings.outputEnabled) return null;
  const samples = 4_096;
  const valueAtPhase = (phase: number): number =>
    settings.dcOffsetVolt +
    (settings.amplitudeVpp / 2) * signalGeneratorNormalizedWave(settings.waveform, phase);
  let previous = valueAtPhase((samples - 1) / samples);
  for (let index = 0; index <= samples; index += 1) {
    const phase = (index % samples) / samples;
    const current = valueAtPhase(phase);
    if (previous < triggerLevelVolt && current >= triggerLevelVolt) return phase;
    previous = current;
  }
  return null;
}

/**
 * An open switch or a reverse-biased junction conducts nothing. The linear
 * solve still returns GMIN-scale residue (~pA) there; reporting it as a
 * measured current would be inventing a value, so anything below the
 * deadband — a thousand times tighter than the 1 µA KCL tolerance — is zero.
 */
const CURRENT_DEADBAND_AMP = 1e-9;
function roundCurrent(value: number): number {
  return Math.abs(value) < CURRENT_DEADBAND_AMP ? 0 : round(value);
}

function propertyError(component: SchematicComponent): string | null {
  if (isServoMotor(component)) {
    const load = component.stateProperties?.['servoLoadPercent'];
    if (
      load !== undefined &&
      (typeof load !== 'number' || !Number.isFinite(load) || load < 0 || load > 100)
    )
      return 'Нагрузка на вал сервопривода должна быть от 0 до 100 %.';
  }
  if (isL298n(component)) return L298N_DC_MODEL.validate(component)[0]?.message ?? null;
  if (component.componentTypeId === 'soil-moisture-sensor')
    return SOIL_MOISTURE_MODEL.validate(component)[0]?.message ?? null;
  if (component.componentTypeId === 'pir-sensor')
    return PIR_SENSOR_MODEL.validate(component)[0]?.message ?? null;
  if (component.componentTypeId === 'temperature-sensor')
    return TMP36_DEVICE_MODEL.validate(component)[0]?.message ?? null;
  if (component.componentTypeId === 'signal-generator') {
    return signalGeneratorValidationMessage(component);
  }
  if (component.componentTypeId === 'oscilloscope') {
    return oscilloscopeValidationMessage(component);
  }
  if (component.componentTypeId === 'regulated-power-supply') {
    return regulatedPowerSupplyValidationMessage(component);
  }
  const capacitorError = capacitorPropertyError(component);
  if (capacitorError) return capacitorError;
  if (isBrushedMotor(component)) {
    const selection = resolveBrushedMotorProfileSelection(component);
    if (!selection.ok) return selection.error.message;
    const outputLoadTorque = Number(
      component.stateProperties?.['outputLoadTorqueNewtonMeter'] ?? 0,
    );
    if (!Number.isFinite(outputLoadTorque) || outputLoadTorque < 0) {
      return 'Момент нагрузки двигателя должен быть неотрицательным конечным числом.';
    }
    const ambientTemperature = Number(
      component.stateProperties?.['ambientTemperatureCelsius'] ?? 25,
    );
    if (
      !Number.isFinite(ambientTemperature) ||
      ambientTemperature < -50 ||
      ambientTemperature > 100
    ) {
      return 'Температура окружающей среды двигателя должна быть от −50 до 100 °C.';
    }
    const shaftLocked = component.stateProperties?.['shaftLocked'];
    if (shaftLocked !== undefined && typeof shaftLocked !== 'boolean') {
      return 'Состояние блокировки вала должно быть логическим значением.';
    }
  }
  if (!Number.isFinite(component.value) || component.value < 0)
    return 'Значение должно быть неотрицательным числом.';
  if (component.kind === 'source' && component.value <= 0)
    return 'Напряжение источника должно быть больше нуля.';
  if ((component.kind === 'lamp' || component.kind === 'potentiometer') && component.value <= 0) {
    return 'Сопротивление должно быть больше нуля.';
  }
  if ((component.kind === 'led' || component.kind === 'diode') && component.value <= 0)
    return 'Прямое падение напряжения должно быть больше нуля.';
  if (component.kind === 'transistor') {
    const transistorType = transistorTypeOf(component);
    if (transistorType === 'npn') {
      return NPN_DEVICE_MODEL.validate(component)[0]?.message ?? null;
    }
    if (transistorType === 'pnp') {
      return PNP_DEVICE_MODEL.validate(component)[0]?.message ?? null;
    }
    if (transistorType === 'fet') {
      const thresholdVoltage = Number(
        component.stateProperties?.['thresholdVoltage'] ?? FET_DEFAULT_THRESHOLD_VOLTAGE,
      );
      const transconductanceFactor = Number(
        component.stateProperties?.['transconductanceFactor'] ??
          FET_DEFAULT_TRANSCONDUCTANCE_FACTOR,
      );
      const maxDrainCurrent = Number(
        component.stateProperties?.['maxDrainCurrent'] ?? FET_DEFAULT_MAX_DRAIN_CURRENT_A,
      );
      if (!Number.isFinite(thresholdVoltage) || thresholdVoltage < 0.5 || thresholdVoltage > 5)
        return 'Пороговое напряжение затвора должно быть от 0,5 до 5 В.';
      if (
        !Number.isFinite(transconductanceFactor) ||
        transconductanceFactor < 0.001 ||
        transconductanceFactor > 10
      )
        return 'Крутизна полевого транзистора должна быть от 0,001 до 10 А/В².';
      if (!Number.isFinite(maxDrainCurrent) || maxDrainCurrent < 0.001 || maxDrainCurrent > 20)
        return 'Допустимый ток стока должен быть от 1 мА до 20 А.';
      return null;
    }
  }
  if (component.kind === 'potentiometer' && (component.wiperPosition ?? 0.5) < 0)
    return 'Положение движка должно быть от 0 до 1.';
  if (component.kind === 'potentiometer' && (component.wiperPosition ?? 0.5) > 1)
    return 'Положение движка должно быть от 0 до 1.';
  return null;
}

function arduinoRuntimeStatesFromController(
  state: ArduinoControllerState | undefined,
): Readonly<Record<string, ArduinoRuntimeState>> {
  if (
    state?.version !== 1 ||
    !Number.isFinite(state.simulationTimeMs) ||
    state.simulationTimeMs < 0 ||
    !Array.isArray(state.boards)
  ) {
    return {};
  }
  return Object.fromEntries(
    state.boards
      .filter(
        (entry) => entry && typeof entry.componentId === 'string' && entry.runtime !== undefined,
      )
      .map((entry) => [entry.componentId, entry.runtime]),
  );
}

function arduinoControllerStateIsCompatible(
  state: ArduinoControllerState | undefined,
  targetTimeMs: number,
  requiredStartTimeMs?: number,
): state is ArduinoControllerState {
  if (
    state?.version !== 1 ||
    !Number.isFinite(state.simulationTimeMs) ||
    state.simulationTimeMs < 0 ||
    state.simulationTimeMs >= targetTimeMs ||
    !Array.isArray(state.boards) ||
    (requiredStartTimeMs !== undefined && state.simulationTimeMs !== requiredStartTimeMs)
  ) {
    return false;
  }
  const componentIds = state.boards.map((entry) => entry?.componentId);
  return (
    componentIds.every(
      (componentId) => typeof componentId === 'string' && componentId.length > 0,
    ) && new Set(componentIds).size === componentIds.length
  );
}

function solveCircuitBase(
  document: ElectronicsDocument,
  options: InternalSolveOptions = {},
): SolveResult {
  const preparation = options.preparation?.(document);
  const l298nExternalSquareWaves =
    preparation?.l298nExternalSquareWaves ??
    (document.components.some((component) => component.componentTypeId === 'signal-generator')
      ? prepareL298nExternalSquareWaves(document, buildNetlist(document).nodeOf)
      : undefined);
  // The live scheduler already splits physical intervals at waveform edges.
  const directPwm =
    !options.clockedRcTransient && !options.heldArduinoSnapshots && hasArduinoPwmProgram(document);
  const directExternalWaves =
    options.l298nPwmSampleTimeMs === undefined && l298nExternalSquareWaves?.waves.size
      ? l298nExternalSquareWaves.waves
      : undefined;
  const orderedCapacitors =
    preparation?.orderedCapacitors ??
    document.components
      .filter(isElectrolyticCapacitor)
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const brushedMotors =
    preparation?.orderedMotors ??
    document.components
      .filter(isBrushedMotor)
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const externalShaft = options.externalShaft;
  const orderedMotors = externalShaft
    ? brushedMotors.filter((component) => component.id !== externalShaft.winding.componentId)
    : brushedMotors;
  const orderedLamps =
    preparation?.orderedLamps ??
    document.components
      .filter((component) => component.kind === 'lamp')
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const orderedMultimeters =
    preparation?.orderedMultimeters ??
    document.components
      .filter((component) => component.componentTypeId === 'multimeter')
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const hasCurrentMeter = orderedMultimeters.some(
    (component) => component.stateProperties?.['measurementMode'] === 'dc-current',
  );
  const orderedThermalComponents =
    preparation?.orderedThermalComponents ??
    document.components
      .filter((component) => thermalProfileFor(component) !== null)
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const transientRequested =
    externalShaft !== undefined ||
    orderedCapacitors.length > 0 ||
    orderedMotors.length > 0 ||
    orderedLamps.length > 0 ||
    hasCurrentMeter ||
    options.simulationTimeMs !== undefined ||
    options.transientState !== undefined;
  if (!transientRequested)
    return solveCircuitStep(document, {
      preparation: options.preparation,
      operatingPointReuse: options.operatingPointReuse,
      ...options,
      arduinoRuntimeStateById: arduinoRuntimeStatesFromController(options.controllerState),
    });

  const peripheralRuntimeStates = {
    hcSr04RuntimeStateById: options.hcSr04RuntimeStateById,
    pingUltrasonicRuntimeStateById: options.pingUltrasonicRuntimeStateById,
    servoRuntimeStateById: options.servoRuntimeStateById,
  };
  const requestedTimeMs = Number.isFinite(options.simulationTimeMs)
    ? Math.max(0, options.simulationTimeMs ?? 0)
    : 0;
  const targetTimeMs =
    options.clockedRcTransient || (directPwm && requestedTimeMs > 0)
      ? requestedTimeMs
      : Math.max(TRANSIENT_INITIAL_SAMPLE_MS, requestedTimeMs);
  const compatibleState = capacitorTransientStateIsCompatible(
    options.transientState,
    orderedCapacitors,
    orderedMotors,
    orderedMultimeters,
    targetTimeMs,
    options.clockedRcTransient,
  )
    ? options.transientState
    : undefined;
  const carriesPhysicalRuntime =
    orderedCapacitors.length > 0 ||
    orderedMotors.length > 0 ||
    orderedMultimeters.length > 0 ||
    orderedThermalComponents.length > 0;
  const compatibleControllerState = arduinoControllerStateIsCompatible(
    options.controllerState,
    targetTimeMs,
    compatibleState?.simulationTimeMs,
  )
    ? compatibleState || !carriesPhysicalRuntime
      ? options.controllerState
      : undefined
    : undefined;
  let arduinoRuntimeStateById = arduinoRuntimeStatesFromController(compatibleControllerState);
  const startTimeMs =
    compatibleState?.simulationTimeMs ?? compatibleControllerState?.simulationTimeMs ?? 0;
  if (
    externalShaft &&
    (startTimeMs !== externalShaft.winding.atMicroseconds / 1000 ||
      orderedCapacitors.length !== 0 ||
      orderedMotors.length !== 0)
  )
    throw new Error('External TT requires compatible history in the selected circuit.');
  const elapsedTimeMs = Math.max(TRANSIENT_INITIAL_SAMPLE_MS, targetTimeMs - startTimeMs);
  const bjtCount = document.components.filter(
    (component) =>
      component.kind === 'transistor' &&
      (transistorTypeOf(component) === 'npn' || transistorTypeOf(component) === 'pnp'),
  ).length;
  const usesSwitchedBjtTransient = orderedCapacitors.length >= 2 && bjtCount >= 2;
  const needsDeterministicAstableStartup =
    compatibleState === undefined &&
    usesSwitchedBjtTransient &&
    orderedCapacitors.every((component) => capacitorParameters(component).initialVoltageVolt === 0);
  const previousVoltageById: Record<string, number> = Object.fromEntries(
    orderedCapacitors.map((component) => {
      const carried = compatibleState?.capacitors.find(
        (entry) => entry.componentId === component.id,
      );
      const initialVoltageVolt = capacitorParameters(component).initialVoltageVolt;
      return [component.id, carried?.voltageVolt ?? initialVoltageVolt];
    }),
  );
  const bjtRegionById: Record<string, 'cutoff' | 'active' | 'saturation'> = Object.fromEntries(
    compatibleState?.bjtRegions?.map((entry) => [entry.componentId, entry.region]) ?? [],
  );
  let motorStateById: Record<string, BrushedMotorTransientStateEntry> = Object.fromEntries(
    orderedMotors.map((component) => {
      const profile = brushedMotorProfile(component);
      if (!profile) throw new Error(`Missing validated motor profile for ${component.id}`);
      const carried = compatibleState?.motors?.find((entry) => entry.componentId === component.id);
      return [component.id, carried ?? createBrushedMotorTransientState(component.id, profile)];
    }),
  );
  const multimeterFuseById = new Map<string, MultimeterFuseTransientStateEntry>(
    orderedMultimeters.map((component) => {
      const carried = compatibleState?.multimeterFuses?.find(
        (entry) => entry.componentId === component.id,
      );
      return [
        component.id,
        carried ?? {
          componentId: component.id,
          profileKey: 'asa-two-terminal-dmm-current-400ma-v1' as const,
          accumulatedI2tAmpSquaredSecond: 0,
          fuseState: 'intact' as const,
        },
      ];
    }),
  );
  if (needsDeterministicAstableStartup) {
    document.components
      .filter(
        (component) =>
          component.kind === 'transistor' &&
          (transistorTypeOf(component) === 'npn' || transistorTypeOf(component) === 'pnp'),
      )
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
      .forEach((component, index) => {
        // A real symmetric pair starts because transistor tolerances and noise
        // are never exactly equal. The deterministic solver uses component ID
        // order only as the first nonlinear operating-point guess; capacitor
        // voltage remains the declared physical initial voltage.
        bjtRegionById[component.id] = index % 2 === 0 ? 'saturation' : 'cutoff';
      });
  }
  const thermalById = new Map<string, ThermalTransientStateEntry>(
    orderedThermalComponents.map((component) => {
      const profile = thermalProfileFor(component)!;
      const profileKey = thermalProfileKey(component, profile);
      const carried = compatibleState?.thermal.find(
        (entry) => entry.componentId === component.id && entry.profileKey === profileKey,
      );
      return [
        component.id,
        carried ?? {
          componentId: component.id,
          profileKey,
          temperatureCelsius: profile.ambientCelsius,
          loadRatio: 0,
          accumulatedDamage: 0,
          failureMode: 'none',
        },
      ];
    }),
  );
  const failedComponentIds = new Set([
    ...[...thermalById.values()]
      .filter((entry) => entry.failureMode === 'open')
      .map((entry) => entry.componentId),
    ...Object.values(motorStateById)
      .filter((entry) => entry.failureMode === 'winding_open')
      .map((entry) => entry.componentId),
  ]);
  let startFailures = compatibleState?.l298nStartFailures;
  const physicalState = (): CapacitorTransientState => ({
    ...(startFailures?.length ? { l298nStartFailures: startFailures } : {}),
    version: 2,
    simulationTimeMs: targetTimeMs,
    capacitors: orderedCapacitors.map((component) => {
      const parameters = capacitorParameters(component);
      return {
        componentId: component.id,
        capacitanceFarad: parameters.capacitanceFarad,
        initialVoltageVolt: parameters.initialVoltageVolt,
        voltageRatingVolt: parameters.voltageRatingVolt,
        voltageVolt: previousVoltageById[component.id] as number,
      };
    }),
    thermal: [...thermalById.values()],
    bjtRegions: Object.entries(bjtRegionById)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([componentId, region]) => ({ componentId, region })),
    motors: orderedMotors.map((component) => motorStateById[component.id]!),
    multimeterFuses: orderedMultimeters.map((component) => multimeterFuseById.get(component.id)!),
  });
  const observeHeldState = (at = targetTimeMs) => {
    const frame = solveCircuitStep(document, {
      preparation: options.preparation,
      operatingPointReuse: options.operatingPointReuse,
      simulationTimeMs: at,
      heldArduinoSnapshots: options.heldArduinoSnapshots,
      clockedArduinoInputs: options.clockedArduinoInputs,
      l298nPwmSampleTimeMs: options.l298nPwmSampleTimeMs,
      l298nExternalSquareWaves,
      ...(directExternalWaves || directPwm ? { arduinoRuntimeStateById } : {}),
      ...peripheralRuntimeStates,
      holdCapacitorVoltages: true,
      holdMotorStates: true,
      heldStartFailures: startFailures,
      externalShaft,
      capacitorPreviousVoltageById: previousVoltageById,
      motorPreviousStateById: motorStateById,
      bjtPreviousRegionById: bjtRegionById,
      lampTemperatureById: Object.fromEntries(
        orderedLamps.map((component) => [
          component.id,
          thermalById.get(component.id)?.temperatureCelsius ??
            INCANDESCENT_LAMP_PROFILE.ambientCelsius,
        ]),
      ),
      meterFuseBlownById: Object.fromEntries(
        [...multimeterFuseById].map(([id, state]) => [id, state.fuseState === 'blown']),
      ),
      failedComponentIds,
      suppressOscilloscopeTrace: true,
    });
    return applyThermalObservations(document, frame, thermalById, failedComponentIds);
  };
  if ((options.clockedRcTransient || directPwm) && startTimeMs === targetTimeMs) {
    return {
      ...observeHeldState(),
      transientState: physicalState(),
      transientAnalysis: { acceptedSteps: 0, rejectedSteps: 0, minStepMs: 0, maxStepMs: 0 },
    };
  }
  let accumulatedIterations = 0;
  let finalResult: SolveResult | null = null;
  let pwm: ReturnType<typeof holdDirectPwm> | undefined;
  if (directPwm) {
    const initial = observeHeldState(startTimeMs);
    if (!initial.solved) return initial;
    accumulatedIterations += initial.iterations;
    arduinoRuntimeStateById = arduinoRuntimeStatesFromController(initial.controllerState);
    pwm = holdDirectPwm(arduinoRuntimeStateById);
  }
  let currentTimeMs = startTimeMs;
  let candidateStepMs = externalShaft
    ? targetTimeMs - startTimeMs
    : Math.min(
        usesSwitchedBjtTransient || orderedMotors.length > 0
          ? MOTOR_TRANSIENT_STEP_MS
          : TRANSIENT_TARGET_STEP_MS,
        elapsedTimeMs,
      );
  let acceptedSteps = 0;
  let carrierSteps = 0;
  let rejectedSteps = 0;
  let minStepMs = Number.POSITIVE_INFINITY;
  let maxStepMs = 0;
  const minimumStepMs =
    options.clockedRcTransient || directExternalWaves || directPwm
      ? Math.max(1e-6, Number.EPSILON * Math.max(1, targetTimeMs) * 4)
      : TRANSIENT_MIN_STEP_MS;

  const voltageFromResult = (result: SolveResult, componentId: string, fallback: number): number =>
    result.components.find((component) => component.componentId === componentId)?.voltageDrop ??
    fallback;

  while (
    currentTimeMs < targetTimeMs &&
    acceptedSteps < TRANSIENT_MAX_ACCEPTED_STEPS + carrierSteps
  ) {
    const remainingMs = targetTimeMs - currentTimeMs;
    const endpointToleranceMs = options.clockedRcTransient
      ? Number.EPSILON * Math.max(1, targetTimeMs) * 8
      : 0;
    const nominalStepMs =
      remainingMs <= candidateStepMs + endpointToleranceMs ? remainingMs : candidateStepMs;
    const nominalEndTimeMs =
      nominalStepMs === remainingMs ? targetTimeMs : currentTimeMs + nominalStepMs;
    const wave =
      pwm || directExternalWaves
        ? directWaveInterval(
            currentTimeMs,
            nominalEndTimeMs,
            targetTimeMs,
            directExternalWaves,
            pwm,
          )
        : undefined;
    const stepEndTimeMs = wave?.until ?? nominalEndTimeMs;
    const heldArduinoSnapshots = pwm?.held ?? options.heldArduinoSnapshots;
    const stepMs = stepEndTimeMs < nominalEndTimeMs ? stepEndTimeMs - currentTimeMs : nominalStepMs;
    const common = {
      capacitorPreviousVoltageById: previousVoltageById,
      bjtPreviousRegionById: bjtRegionById,
      motorPreviousStateById: motorStateById,
      lampTemperatureById: Object.fromEntries(
        orderedLamps.map((component) => [
          component.id,
          thermalById.get(component.id)?.temperatureCelsius ??
            INCANDESCENT_LAMP_PROFILE.ambientCelsius,
        ]),
      ),
      failedComponentIds,
      meterFuseBlownById: Object.fromEntries(
        [...multimeterFuseById].map(([componentId, state]) => [
          componentId,
          state.fuseState === 'blown',
        ]),
      ),
      arduinoRuntimeStateById,
      heldArduinoSnapshots,
      clockedArduinoInputs: options.clockedArduinoInputs,
      l298nPwmSampleTimeMs: wave?.sampleMs ?? options.l298nPwmSampleTimeMs,
      l298nExternalSquareSampleTimeMs: directExternalWaves ? currentTimeMs : undefined,
      l298nExternalSquareWaves,
      ...peripheralRuntimeStates,
    } as const;
    let acceptedResult: SolveResult;
    let acceptedMotorStateById = motorStateById;
    let estimatedErrorVolt = 0;

    if (orderedCapacitors.length === 0) {
      acceptedResult = solveCircuitStep(document, {
        preparation: options.preparation,
        operatingPointReuse: options.operatingPointReuse,
        externalShaft,
        ...common,
        simulationTimeMs: stepEndTimeMs,
        transientStepSeconds: stepMs / 1_000,
      });
      accumulatedIterations += acceptedResult.iterations;
      if (acceptedResult.solved) {
        acceptedMotorStateById = advanceMotorStates(
          orderedMotors,
          motorStateById,
          acceptedResult,
          stepMs / 1_000,
        );
      }
    } else if (usesSwitchedBjtTransient) {
      // A transistor switching event is discontinuous, so Richardson error
      // estimation (one full step versus two half steps) can repeatedly chase
      // the threshold without crossing it. A bounded 1 ms backward-Euler step
      // is deterministic, stable and lets multivibrators actually change
      // state instead of asymptotically freezing at VBE.
      const switched = solveCircuitStep(document, {
        preparation: options.preparation,
        operatingPointReuse: options.operatingPointReuse,
        ...common,
        simulationTimeMs: stepEndTimeMs,
        transientStepSeconds: stepMs / 1_000,
      });
      accumulatedIterations += switched.iterations;
      if (!switched.solved) {
        if (switched.status === 'nonconvergent' && stepMs > SWITCHED_BJT_MIN_STEP_MS) {
          rejectedSteps += 1;
          candidateStepMs = Math.max(SWITCHED_BJT_MIN_STEP_MS, stepMs / 2);
          continue;
        }
        return {
          ...switched,
          iterations: accumulatedIterations,
          ...(compatibleState ? { transientState: compatibleState } : {}),
        };
      }
      acceptedResult = switched;
      acceptedMotorStateById = advanceMotorStates(
        orderedMotors,
        motorStateById,
        acceptedResult,
        stepMs / 1_000,
      );
    } else {
      const full = solveCircuitStep(document, {
        preparation: options.preparation,
        operatingPointReuse: options.operatingPointReuse,
        ...common,
        simulationTimeMs: stepEndTimeMs,
        transientStepSeconds: stepMs / 1_000,
      });
      const halfStepMs = stepMs / 2;
      const firstHalf = solveCircuitStep(document, {
        preparation: options.preparation,
        operatingPointReuse: options.operatingPointReuse,
        ...common,
        simulationTimeMs: currentTimeMs + halfStepMs,
        transientStepSeconds: halfStepMs / 1_000,
      });
      const halfVoltageById: Record<string, number> = Object.fromEntries(
        orderedCapacitors.map((capacitor) => [
          capacitor.id,
          voltageFromResult(firstHalf, capacitor.id, previousVoltageById[capacitor.id] as number),
        ]),
      );
      const halfMotorStateById = firstHalf.solved
        ? advanceMotorStates(orderedMotors, motorStateById, firstHalf, halfStepMs / 1_000)
        : motorStateById;
      const secondHalf = solveCircuitStep(document, {
        preparation: options.preparation,
        operatingPointReuse: options.operatingPointReuse,
        simulationTimeMs: stepEndTimeMs,
        transientStepSeconds: halfStepMs / 1_000,
        capacitorPreviousVoltageById: halfVoltageById,
        bjtPreviousRegionById: bjtRegionById,
        motorPreviousStateById: halfMotorStateById,
        lampTemperatureById: common.lampTemperatureById,
        failedComponentIds,
        meterFuseBlownById: common.meterFuseBlownById,
        arduinoRuntimeStateById: arduinoRuntimeStatesFromController(firstHalf.controllerState),
        heldArduinoSnapshots,
        clockedArduinoInputs: options.clockedArduinoInputs,
        l298nPwmSampleTimeMs: common.l298nPwmSampleTimeMs,
        l298nExternalSquareSampleTimeMs: common.l298nExternalSquareSampleTimeMs,
        l298nExternalSquareWaves,
        ...peripheralRuntimeStates,
      });
      accumulatedIterations += full.iterations + firstHalf.iterations + secondHalf.iterations;
      const failedSolve = [full, firstHalf, secondHalf].find((result) => !result.solved);
      if (failedSolve) {
        if (failedSolve.status === 'nonconvergent' && stepMs > minimumStepMs) {
          rejectedSteps += 1;
          candidateStepMs = Math.max(minimumStepMs, stepMs / 2);
          continue;
        }
        return {
          ...failedSolve,
          iterations: accumulatedIterations,
          ...(compatibleState ? { transientState: compatibleState } : {}),
        };
      }
      acceptedMotorStateById = advanceMotorStates(
        orderedMotors,
        halfMotorStateById,
        secondHalf,
        halfStepMs / 1_000,
      );
      estimatedErrorVolt = Math.max(
        0,
        ...orderedCapacitors.map((capacitor) =>
          Math.abs(
            voltageFromResult(full, capacitor.id, previousVoltageById[capacitor.id] as number) -
              voltageFromResult(
                secondHalf,
                capacitor.id,
                previousVoltageById[capacitor.id] as number,
              ),
          ),
        ),
      );
      const scaleVolt = Math.max(
        1,
        ...orderedCapacitors.map((capacitor) =>
          Math.abs(
            voltageFromResult(
              secondHalf,
              capacitor.id,
              previousVoltageById[capacitor.id] as number,
            ),
          ),
        ),
      );
      const toleranceVolt =
        TRANSIENT_ABSOLUTE_TOLERANCE_VOLT + TRANSIENT_RELATIVE_TOLERANCE * scaleVolt;
      if (estimatedErrorVolt > toleranceVolt && stepMs > minimumStepMs) {
        rejectedSteps += 1;
        candidateStepMs = Math.max(minimumStepMs, stepMs / 2);
        continue;
      }
      if (options.clockedRcTransient && estimatedErrorVolt > toleranceVolt) {
        return {
          ...secondHalf,
          solved: false,
          status: 'nonconvergent',
          diagnostics: [
            {
              code: 'numerical_instability',
              severity: 'error',
              message: 'RC-процесс быстрее допустимого шага: требуемая погрешность не достигнута.',
            },
          ],
        };
      }
      acceptedResult = secondHalf;
    }

    motorStateById = acceptedMotorStateById;
    if (!directPwm)
      arduinoRuntimeStateById = arduinoRuntimeStatesFromController(acceptedResult.controllerState);

    if (!acceptedResult.solved) {
      return {
        ...acceptedResult,
        iterations: accumulatedIterations,
        ...(compatibleState ? { transientState: compatibleState } : {}),
      };
    }

    for (const capacitor of orderedCapacitors) {
      if (options.clockedRcTransient && failedComponentIds.has(capacitor.id)) continue;
      previousVoltageById[capacitor.id] = voltageFromResult(
        acceptedResult,
        capacitor.id,
        previousVoltageById[capacitor.id] as number,
      );
    }
    for (const component of acceptedResult.components) {
      if (
        component.operatingRegion === 'cutoff' ||
        component.operatingRegion === 'active' ||
        component.operatingRegion === 'saturation'
      ) {
        bjtRegionById[component.componentId] = component.operatingRegion;
      }
    }

    let failureOccurred = false;
    for (const component of orderedMultimeters) {
      const previous = multimeterFuseById.get(component.id)!;
      if (
        previous.fuseState === 'blown' ||
        component.stateProperties?.['measurementMode'] !== 'dc-current'
      ) {
        continue;
      }
      const componentResult = acceptedResult.components.find(
        (entry) => entry.componentId === component.id,
      );
      if (!componentResult) continue;
      const currentAmp = Math.abs(componentResult.measuredValue ?? componentResult.current);
      const accumulatedI2tAmpSquaredSecond =
        previous.accumulatedI2tAmpSquaredSecond +
        Math.max(
          0,
          currentAmp * currentAmp -
            MULTIMETER_DC_CURRENT_FUSE_RATING_AMP * MULTIMETER_DC_CURRENT_FUSE_RATING_AMP,
        ) *
          (stepMs / 1_000);
      const fuseState =
        accumulatedI2tAmpSquaredSecond >= MULTIMETER_DC_CURRENT_FUSE_I2T_LIMIT_AMP_SQUARED_SECOND
          ? ('blown' as const)
          : ('intact' as const);
      multimeterFuseById.set(component.id, {
        ...previous,
        accumulatedI2tAmpSquaredSecond,
        fuseState,
      });
      if (fuseState === 'blown') failureOccurred = true;
    }
    for (const motorState of Object.values(motorStateById)) {
      if (
        motorState.failureMode === 'winding_open' &&
        !failedComponentIds.has(motorState.componentId)
      ) {
        failedComponentIds.add(motorState.componentId);
        failureOccurred = true;
      }
    }
    for (const component of orderedThermalComponents) {
      const previous = thermalById.get(component.id)!;
      if (previous.failureMode === 'open') continue;
      const componentResult = acceptedResult.components.find(
        (entry) => entry.componentId === component.id,
      );
      if (!componentResult) continue;
      const profile = thermalProfileFor(component)!;
      const epoch = options.thermalEpochs?.get(component.id);
      const observation =
        component.kind === 'lamp'
          ? advanceIncandescentLampThermalState(
              componentResult,
              previous.temperatureCelsius,
              previous.accumulatedDamage,
              stepMs / 1_000,
            )
          : advanceThermalState(
              profile,
              componentResult,
              epoch?.temperatureCelsius ?? previous.temperatureCelsius,
              epoch?.accumulatedDamage ?? previous.accumulatedDamage,
              epoch
                ? (Math.round(stepEndTimeMs * 1000) - epoch.atMicroseconds) / 1_000_000
                : stepMs / 1_000,
            );
      const failureMode = observation.failed ? ('open' as const) : ('none' as const);
      thermalById.set(component.id, nextThermalEntry(previous, observation));
      if (failureMode === 'open') {
        failedComponentIds.add(component.id);
        failureOccurred = true;
      }
    }

    if (failureOccurred) {
      if (externalShaft) {
        return {
          ...acceptedResult,
          solved: false,
          status: 'nonconvergent',
          diagnostics: [
            ...acceptedResult.diagnostics,
            {
              code: 'numerical_instability',
              severity: 'error',
              message: 'A circuit component opened during a coupled TT interval.',
            },
          ],
        };
      }
      const postFailure = solveCircuitStep(document, {
        preparation: options.preparation,
        operatingPointReuse: options.operatingPointReuse,
        heldArduinoSnapshots,
        clockedArduinoInputs: options.clockedArduinoInputs,
        l298nPwmSampleTimeMs: common.l298nPwmSampleTimeMs,
        l298nExternalSquareSampleTimeMs: common.l298nExternalSquareSampleTimeMs,
        l298nExternalSquareWaves,
        ...peripheralRuntimeStates,
        holdCapacitorVoltages: options.clockedRcTransient,
        simulationTimeMs: stepEndTimeMs,
        transientStepSeconds: TRANSIENT_FAILURE_EVENT_STEP_MS / 1_000,
        capacitorPreviousVoltageById: previousVoltageById,
        bjtPreviousRegionById: bjtRegionById,
        motorPreviousStateById: motorStateById,
        lampTemperatureById: Object.fromEntries(
          orderedLamps.map((component) => [
            component.id,
            thermalById.get(component.id)?.temperatureCelsius ??
              INCANDESCENT_LAMP_PROFILE.ambientCelsius,
          ]),
        ),
        failedComponentIds,
        meterFuseBlownById: Object.fromEntries(
          [...multimeterFuseById].map(([componentId, state]) => [
            componentId,
            state.fuseState === 'blown',
          ]),
        ),
        arduinoRuntimeStateById,
      });
      accumulatedIterations += postFailure.iterations;
      if (options.clockedRcTransient && !postFailure.solved) return postFailure;
      if (postFailure.solved) {
        acceptedResult = postFailure;
        // The post-fault solve includes the winding impulse. Retain its
        // signed branch currents for the held observation (parallel motors
        // can still exchange current), without advancing the rotors or heat.
        for (const { componentId, current } of postFailure.components) {
          const prior = motorStateById[componentId];
          if (prior && Object.hasOwn(motorStateById, componentId))
            motorStateById[componentId] = { ...prior, currentAmp: current };
        }
        for (const capacitor of orderedCapacitors) {
          if (options.clockedRcTransient) continue;
          previousVoltageById[capacitor.id] = voltageFromResult(
            postFailure,
            capacitor.id,
            previousVoltageById[capacitor.id] as number,
          );
        }
      }
    }

    // When the bridge opens after a brownout, VS and +5V can immediately
    // recover. Preserve the fact that this command failed under load only
    // for zero-time observations. Never seed the next physical step with it.
    startFailures = undefined;
    if (options.clockedRcTransient && orderedMotors.length) {
      for (const d of acceptedResult.diagnostics) {
        if (d.code !== 'l298n_logic_supply') continue;
        const driver = acceptedResult.components.find((c) => c.componentId === d.componentIds?.[0]);
        if (!driver?.energized || driver.lit !== false) continue;
        const v = driver.terminalVoltages;
        const rail = Number(v['+5V']) - Number(v.GND);
        if (
          rail >= L298N_BOARD_PROFILE.logicOperatingMinimumVolt &&
          rail <= L298N_BOARD_PROFILE.logicMaximumVolt
        )
          startFailures = [
            ...(startFailures ?? []),
            { componentId: driver.componentId, inputs: l298nControlLevels(v) },
          ];
      }
    }
    finalResult = applyThermalObservations(
      document,
      acceptedResult,
      thermalById,
      failedComponentIds,
    );
    // Show the settled endpoint, not the 1 µs opening impulse.
    const motorFaultEdge =
      options.clockedRcTransient && failureOccurred && orderedMotors.length > 0;
    if (wave?.settle || (stepEndTimeMs === targetTimeMs && motorFaultEdge)) {
      finalResult = observeHeldState(stepEndTimeMs);
      if (!finalResult.solved) return finalResult;
      accumulatedIterations += finalResult.iterations;
      if (pwm) {
        arduinoRuntimeStateById = arduinoRuntimeStatesFromController(finalResult.controllerState);
        pwm = holdDirectPwm(arduinoRuntimeStateById);
      }
    }
    currentTimeMs = stepEndTimeMs;
    acceptedSteps += 1;
    if (wave?.carrier && carrierSteps < TRANSIENT_MAX_ACCEPTED_STEPS) carrierSteps++;
    minStepMs = Math.min(minStepMs, stepMs);
    maxStepMs = Math.max(maxStepMs, stepMs);
    const scaleVolt = Math.max(
      1,
      ...orderedCapacitors.map((component) => Math.abs(previousVoltageById[component.id] ?? 0)),
    );
    const toleranceVolt =
      TRANSIENT_ABSOLUTE_TOLERANCE_VOLT + TRANSIENT_RELATIVE_TOLERANCE * scaleVolt;
    if (wave?.restart) {
      candidateStepMs = 1;
      continue;
    }
    candidateStepMs =
      usesSwitchedBjtTransient || orderedMotors.length > 0
        ? Math.min(SWITCHED_BJT_TRANSIENT_STEP_MS, Math.max(SWITCHED_BJT_MIN_STEP_MS, stepMs * 2))
        : Math.min(
            TRANSIENT_MAX_STEP_MS,
            estimatedErrorVolt < toleranceVolt / 8 ? stepMs * 2 : stepMs,
          );
  }

  if (!finalResult || currentTimeMs < targetTimeMs) {
    const result =
      finalResult ??
      solveCircuitStep(document, {
        preparation: options.preparation,
        operatingPointReuse: options.operatingPointReuse,
        heldArduinoSnapshots: options.heldArduinoSnapshots,
        clockedArduinoInputs: options.clockedArduinoInputs,
        l298nPwmSampleTimeMs: options.l298nPwmSampleTimeMs,
        ...peripheralRuntimeStates,
        failedComponentIds,
        motorPreviousStateById: motorStateById,
        arduinoRuntimeStateById,
        lampTemperatureById: Object.fromEntries(
          orderedLamps.map((component) => [
            component.id,
            thermalById.get(component.id)?.temperatureCelsius ??
              INCANDESCENT_LAMP_PROFILE.ambientCelsius,
          ]),
        ),
      });
    return {
      ...result,
      solved: false,
      status: 'nonconvergent',
      diagnostics: [
        ...result.diagnostics,
        {
          code: 'numerical_instability',
          severity: 'error',
          message: 'Переходный расчёт не достиг заданного времени с допустимой погрешностью.',
          suggestedAction: 'Проверьте параметры быстрого переходного процесса.',
        },
      ],
      iterations: accumulatedIterations,
    };
  }

  return {
    ...finalResult,
    iterations: accumulatedIterations,
    transientState: physicalState(),
    transientAnalysis: {
      acceptedSteps,
      rejectedSteps,
      minStepMs: Number.isFinite(minStepMs) ? minStepMs : 0,
      maxStepMs,
    },
  };
}

function sampledOscilloscopeTrace(
  document: ElectronicsDocument,
  scope: SchematicComponent,
  generator: SchematicComponent,
): readonly { readonly timeMs: number; readonly voltageVolt: number }[] | undefined {
  const scopeSettings = oscilloscopeSettings(scope);
  const generatorSettings = signalGeneratorSettings(generator);
  if (!scopeSettings.displayEnabled || !generatorSettings.outputEnabled) return undefined;

  // Components with stored energy need their carried transient history. This
  // deterministic sampler is for stateless paths such as generator -> resistor
  // -> oscilloscope, including static diode and transistor stages.
  if (
    document.components.some(
      (component) =>
        isElectrolyticCapacitor(component) ||
        isBrushedMotor(component) ||
        component.kind === 'lamp',
    )
  ) {
    return undefined;
  }

  const windowMs = scopeSettings.timePerDivisionMs * 10;
  const triggerPhase = signalGeneratorRisingTriggerPhase(
    generatorSettings,
    generatorSettings.dcOffsetVolt,
  );
  const startTimeMs =
    triggerPhase === null
      ? -windowMs * 0.2
      : (triggerPhase / generatorSettings.frequencyHz) * 1_000 - windowMs * 0.2;
  const samples: { timeMs: number; voltageVolt: number }[] = [];
  for (let index = 0; index <= 160; index += 1) {
    const timeMs = startTimeMs + (windowMs * index) / 160;
    const sampled = solveCircuitStep(document, {
      simulationTimeMs: timeMs,
      suppressOscilloscopeTrace: true,
    });
    if (!sampled.solved) return undefined;
    const scopeResult = sampled.components.find((entry) => entry.componentId === scope.id);
    if (!scopeResult) return undefined;
    samples.push({
      timeMs: round(timeMs, 6),
      voltageVolt: round(scopeResult.oscilloscopeInputVoltageVolt ?? scopeResult.voltageDrop, 9),
    });
  }
  return samples;
}

function addSampledOscilloscopeTraces(
  document: ElectronicsDocument,
  result: SolveResult,
): SolveResult {
  if (!result.solved) return result;
  const generators = document.components
    .filter(
      (component) =>
        component.componentTypeId === 'signal-generator' &&
        signalGeneratorSettings(component).outputEnabled,
    )
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  if (generators.length !== 1) return result;
  const generator = generators[0]!;
  const generatorSettings = signalGeneratorSettings(generator);
  let changed = false;
  const components = result.components.map((componentResult) => {
    if (componentResult.oscilloscopeTrace?.length) return componentResult;
    const scope = document.components.find(
      (candidate) =>
        candidate.id === componentResult.componentId &&
        candidate.componentTypeId === 'oscilloscope',
    );
    if (!scope) return componentResult;
    const trace = sampledOscilloscopeTrace(document, scope, generator);
    if (!trace?.length) return componentResult;
    changed = true;
    const voltages = trace.map((sample) => sample.voltageVolt);
    return {
      ...componentResult,
      oscilloscopeFrequencyHz: round(generatorSettings.frequencyHz, 3),
      oscilloscopeAmplitudeVpp: round(Math.max(...voltages) - Math.min(...voltages), 3),
      oscilloscopeTrace: trace,
    };
  });
  return changed ? { ...result, components } : result;
}

export function solveCircuit(
  document: ElectronicsDocument,
  options: SolveOptions = {},
): SolveResult {
  return addSampledOscilloscopeTraces(document, solveCircuitBase(document, options));
}

function capacitorTransientStateIsCompatible(
  state: CapacitorTransientState | undefined,
  capacitors: readonly SchematicComponent[],
  motors: readonly SchematicComponent[],
  multimeters: readonly SchematicComponent[],
  targetTimeMs: number,
  allowSameTime = false,
): state is CapacitorTransientState {
  if (
    state?.version !== 2 ||
    !Number.isFinite(state.simulationTimeMs) ||
    state.simulationTimeMs < 0 ||
    (allowSameTime
      ? state.simulationTimeMs > targetTimeMs
      : state.simulationTimeMs >= targetTimeMs) ||
    !Array.isArray(state.capacitors) ||
    !Array.isArray(state.thermal) ||
    (state.l298nStartFailures !== undefined &&
      (!Array.isArray(state.l298nStartFailures) ||
        !motors.length ||
        !state.l298nStartFailures.every(
          (e) =>
            typeof e?.componentId === 'string' &&
            typeof e.inputs === 'string' &&
            /^[01?]{6}$/.test(e.inputs),
        ) ||
        new Set(state.l298nStartFailures.map((e) => e.componentId)).size !==
          state.l298nStartFailures.length)) ||
    state.capacitors.length !== capacitors.length ||
    (motors.length > 0
      ? !Array.isArray(state.motors) || state.motors.length !== motors.length
      : Array.isArray(state.motors) && state.motors.length > 0) ||
    (multimeters.length > 0
      ? !Array.isArray(state.multimeterFuses) || state.multimeterFuses.length !== multimeters.length
      : Array.isArray(state.multimeterFuses) && state.multimeterFuses.length > 0)
  ) {
    return false;
  }
  return (
    capacitors.every((component, index) => {
      const entry = state.capacitors[index];
      const parameters = capacitorParameters(component);
      return (
        entry?.componentId === component.id &&
        entry.capacitanceFarad === parameters.capacitanceFarad &&
        entry.initialVoltageVolt === parameters.initialVoltageVolt &&
        entry.voltageRatingVolt === parameters.voltageRatingVolt &&
        Number.isFinite(entry.voltageVolt)
      );
    }) &&
    motors.every((component, index) => {
      const entry = state.motors?.[index];
      const profile = brushedMotorProfile(component);
      return Boolean(
        entry && profile && brushedMotorTransientStateIsCompatible(entry, component.id, profile),
      );
    }) &&
    multimeters.every((component, index) => {
      const entry = state.multimeterFuses?.[index];
      return Boolean(
        entry &&
        entry.componentId === component.id &&
        entry.profileKey === 'asa-two-terminal-dmm-current-400ma-v1' &&
        Number.isFinite(entry.accumulatedI2tAmpSquaredSecond) &&
        entry.accumulatedI2tAmpSquaredSecond >= 0 &&
        (entry.fuseState === 'intact' || entry.fuseState === 'blown'),
      );
    })
  );
}

/** Domain scheduler adapter: the existing MNA solver, with all controllers held. */
export function solveCircuitWithHeldArduino(
  document: ElectronicsDocument,
  simulationTimeMs: number,
  snapshots: ReadonlyMap<string, ArduinoRuntimeSnapshot>,
  hcSr04States?: ReadonlyMap<string, HcSr04RuntimeState>,
  pingUltrasonicStates?: ReadonlyMap<string, PingUltrasonicRuntimeState>,
  servoStates?: ReadonlyMap<string, ServoMotorRuntimeState>,
  preparation?: CircuitSolvePreparation,
  operatingPointReuse?: ArduinoOperatingPointReuse,
): SolveResult {
  return issueArduinoQualityReceipt(
    solveCircuitStep(document, {
      preparation,
      operatingPointReuse,
      simulationTimeMs,
      heldArduinoSnapshots: snapshots,
      clockedArduinoInputs: true,
      ...(hcSr04States ? { hcSr04RuntimeStateById: hcSr04States } : {}),
      ...(pingUltrasonicStates ? { pingUltrasonicRuntimeStateById: pingUltrasonicStates } : {}),
      ...(servoStates ? { servoRuntimeStateById: servoStates } : {}),
      suppressOscilloscopeTrace: true,
    }),
    operatingPointReuse,
    document,
  );
}

/** Validate persisted RC history before the scheduler can consume any of it. */
export function clockedRcStateIsCompatible(
  document: ElectronicsDocument,
  state: CapacitorTransientState,
  targetTimeMs: number,
): boolean {
  if (
    document.components.some(isBrushedMotor) ||
    document.components.some((component) => component.componentTypeId === 'multimeter')
  )
    return false;
  return clockedPhysicalStateIsCompatible(document, state, targetTimeMs);
}

/** Exact physical histories accepted by the shared electrical clock. */
export function clockedPhysicalStateIsCompatible(
  document: ElectronicsDocument,
  state: CapacitorTransientState,
  targetTimeMs: number,
): boolean {
  const ordered = [...document.components].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const thermal = ordered.filter((component) => thermalProfileFor(component) !== null);
  const bjts = new Set(
    ordered.filter((component) => component.kind === 'transistor').map((component) => component.id),
  );
  return (
    capacitorTransientStateIsCompatible(
      state,
      ordered.filter(isElectrolyticCapacitor),
      ordered.filter(isBrushedMotor),
      ordered.filter((component) => component.componentTypeId === 'multimeter'),
      targetTimeMs,
      true,
    ) &&
    state.thermal.length === thermal.length &&
    (!state.l298nStartFailures ||
      state.l298nStartFailures.every((e) =>
        ordered.some((c) => c.id === e.componentId && isL298n(c)),
      )) &&
    (state.bjtRegions === undefined ||
      (Array.isArray(state.bjtRegions) &&
        new Set(state.bjtRegions.map((entry) => entry?.componentId)).size ===
          state.bjtRegions.length &&
        state.bjtRegions.every(
          (entry) =>
            entry &&
            bjts.has(entry.componentId) &&
            ['cutoff', 'active', 'saturation'].includes(entry.region),
        ))) &&
    (state.motors ?? []).every(
      (entry) => Math.abs(entry.simulationTimeSeconds * 1000 - state.simulationTimeMs) < 1e-8,
    ) &&
    state.thermal.every((entry, index) => {
      const component = thermal[index]!;
      return (
        entry?.componentId === component.id &&
        entry.profileKey === thermalProfileKey(component, thermalProfileFor(component)!) &&
        Number.isFinite(entry.temperatureCelsius) &&
        Number.isFinite(entry.loadRatio) &&
        entry.loadRatio >= 0 &&
        Number.isFinite(entry.accumulatedDamage) &&
        entry.accumulatedDamage >= 0 &&
        (entry.failureMode === 'none' || entry.failureMode === 'open')
      );
    })
  );
}

/** RC phase adapter. Caller validates the profile/history; no controller is executed here. */
export function solveRcCircuitWithHeldArduino(
  document: ElectronicsDocument,
  simulationTimeMs: number,
  snapshots: ReadonlyMap<string, ArduinoRuntimeSnapshot>,
  transientState?: CapacitorTransientState,
  hcSr04States?: ReadonlyMap<string, HcSr04RuntimeState>,
  pingUltrasonicStates?: ReadonlyMap<string, PingUltrasonicRuntimeState>,
  servoStates?: ReadonlyMap<string, ServoMotorRuntimeState>,
  preparation?: CircuitSolvePreparation,
  operatingPointReuse?: ArduinoOperatingPointReuse,
  thermalEpochs?: ReadonlyMap<string, ArduinoThermalEpoch>,
  externalShaft?: ExternalShaftStep,
  l298nPwmSampleTimeMs?: number,
): SolveResult {
  return issueArduinoQualityReceipt(
    solveCircuitBase(document, {
      preparation,
      operatingPointReuse: externalShaft ? undefined : operatingPointReuse,
      thermalEpochs,
      externalShaft,
      simulationTimeMs,
      ...(transientState ? { transientState } : {}),
      heldArduinoSnapshots: snapshots,
      clockedArduinoInputs: true,
      ...(hcSr04States ? { hcSr04RuntimeStateById: hcSr04States } : {}),
      ...(pingUltrasonicStates ? { pingUltrasonicRuntimeStateById: pingUltrasonicStates } : {}),
      ...(servoStates ? { servoRuntimeStateById: servoStates } : {}),
      clockedRcTransient: true,
      l298nPwmSampleTimeMs,
      suppressOscilloscopeTrace: true,
    }),
    externalShaft ? undefined : operatingPointReuse,
    document,
  );
}

/** TEST_ONLY. One bounded external TT winding interval or a same-time observation. */
export function solveRcCircuitWithHeldArduinoAndExternalShaft(
  input: ExternalShaftInput,
  document: ElectronicsDocument,
  snapshots: ReadonlyMap<string, ArduinoRuntimeSnapshot>,
  transientState: CapacitorTransientState | undefined,
  hcSr04States: ReadonlyMap<string, HcSr04RuntimeState>,
  pingUltrasonicStates: ReadonlyMap<string, PingUltrasonicRuntimeState>,
  servoStates: ReadonlyMap<string, ServoMotorRuntimeState>,
  preparation: CircuitSolvePreparation | undefined,
  l298nPwmSampleTimeMs?: number,
) {
  const { winding, toMicroseconds, angularVelocityRadPerSecond } = input;
  const component = document.components.find((entry) => entry.id === winding.componentId);
  const profile = component && brushedMotorProfile(component);
  if (
    !profile ||
    profile.profileId !== winding.profileId ||
    profile.profileVersion !== winding.profileVersion ||
    !Number.isSafeInteger(toMicroseconds) ||
    toMicroseconds < winding.atMicroseconds ||
    toMicroseconds - winding.atMicroseconds > TT_NATIVE_DRIVE_MAX_INTERVAL_US ||
    !Number.isFinite(angularVelocityRadPerSecond)
  )
    throw new Error('Invalid TT shaft electrical interval.');
  const held = toMicroseconds === winding.atMicroseconds;
  const prepared = held
    ? undefined
    : prepareBrushedMotorExternalShaft(profile, winding, {
        componentId: winding.componentId,
        profileId: winding.profileId,
        profileVersion: winding.profileVersion,
        axis: 'positive-output-shaft',
        fromMicroseconds: winding.atMicroseconds,
        toMicroseconds,
        outputAngularVelocityRadPerSecond: angularVelocityRadPerSecond,
      });
  let accepted: { voltageVolt: number; transition: BrushedMotorExternalShaftResult } | undefined;
  const frame = solveRcCircuitWithHeldArduino(
    document,
    toMicroseconds / 1000,
    snapshots,
    transientState,
    hcSr04States,
    pingUltrasonicStates,
    servoStates,
    preparation,
    undefined,
    undefined,
    {
      winding,
      prepared,
      record(voltageVolt, transition) {
        if (accepted) throw new Error('The TT electrical interval was observed twice.');
        accepted = { voltageVolt, transition };
      },
    },
    l298nPwmSampleTimeMs,
  );
  if (frame.solved && !held && !accepted) throw new Error('Missing solved TT winding branch.');
  return { frame, accepted };
}

export function createPassiveScanReader() {
  return passiveReader(TRANSIENT_TARGET_STEP_MS);
}

function solveCircuitStep(
  document: ElectronicsDocument,
  options: InternalSolveOptions = {},
): SolveResult {
  // A resistive display or breadboard has no time-dependent electrical state
  // between GPIO changes. Cache only the DC step, before thermal integration,
  // observer updates and KCL verification. Input edits replace the preparation.
  const preparation = options.preparation?.(document);
  const points = preparation?.scanPoints;
  const snapshots = options.heldArduinoSnapshots;
  if (!points || snapshots?.size !== 1 || options.failedComponentIds?.size)
    return solveElectricalStep(document, options, preparation);
  const snapshot = snapshots.values().next().value!;
  const key = scanPointKey(snapshot.state, options.bjtPreviousRegionById);
  if (!key) return solveElectricalStep(document, options, preparation);
  const cached = points.get(key);
  if (cached)
    return {
      ...cached,
      controllerState: controllerObservation(snapshots, options.simulationTimeMs ?? 0)!,
    };
  const result = solveElectricalStep(document, options, preparation);
  if (result.solved && preparation.projection)
    preparation.receipts.set(result.nodes, { key, point: result });
  if (
    result.solved &&
    points.size < (document.components.some((c) => c.kind === 'breadboard') ? 48 : 128)
  )
    points.set(key, result);
  return result;
}

function solveElectricalStep(
  document: ElectronicsDocument,
  options: InternalSolveOptions,
  preparation: ReturnType<CircuitSolvePreparation> | undefined,
): SolveResult {
  const diagnostics: Diagnostic[] = [];
  const netlist = preparation?.netlist ?? buildNetlist(document);
  const failedComponentIds = options.failedComponentIds ?? new Set<string>();
  // Only actual lamp IDs have filament temperatures. Carry one resistance
  // through both the matrix stamp and the measured current for this frame.
  let photoresistorLight:
    Map<string, { illuminanceLux: number; resistanceOhm: number }> | undefined;
  if (options.lampTemperatureById && Object.keys(options.lampTemperatureById).length > 0) {
    for (const component of document.components) {
      const lampId = photoresistorLightSourceId(component);
      if (!lampId || !Object.hasOwn(options.lampTemperatureById, lampId)) continue;
      const lampBrightness = failedComponentIds.has(lampId)
        ? 0
        : incandescentLampBrightnessPercent(options.lampTemperatureById[lampId]!);
      const illuminanceLux = photoresistorIlluminanceWithLampLux(component, lampBrightness);
      (photoresistorLight ??= new Map()).set(component.id, {
        illuminanceLux,
        resistanceOhm: photoresistorResistanceAtIlluminanceOhm(illuminanceLux),
      });
    }
  }
  const simulationTimeMs = options.simulationTimeMs ?? 0;
  // Duty is retained in the runtime. Every load sees the same instantaneous
  // level, including the solver's held sample during an integration interval.
  const hasL298n = document.components.some(isL298n);
  const externalWaves =
    options.l298nExternalSquareWaves ??
    preparation?.l298nExternalSquareWaves ??
    (hasL298n || document.components.some((c) => c.componentTypeId === 'signal-generator')
      ? prepareL298nExternalSquareWaves(document, netlist.nodeOf)
      : undefined);
  const branchesForSnapshots = (snapshots: ReadonlyMap<string, ArduinoRuntimeSnapshot>) =>
    document.components.flatMap((component) =>
      failedComponentIds.has(component.id)
        ? []
        : (() => {
            const snapshot = snapshots.get(component.id);
            if (!snapshot) return [];
            const branches = arduinoOutputBranchesFromSnapshot(
              component,
              snapshot,
              simulationTimeMs,
            );
            return branches.map((branch) => {
              return {
                component,
                ...branch,
                ...(!branch.id.startsWith('servo-')
                  ? {
                      targetVoltage: sampleArduinoPwmVoltage(
                        branch.terminal,
                        branch.targetVoltage,
                        options.l298nPwmSampleTimeMs ?? simulationTimeMs,
                      ),
                    }
                  : {}),
              };
            });
          })(),
    );
  const earlyBranches =
    options.operatingPointReuse && options.heldArduinoSnapshots && failedComponentIds.size === 0
      ? branchesForSnapshots(options.heldArduinoSnapshots)
      : undefined;
  const earlySlot = earlyBranches
    ? options.operatingPointReuse?.(
        document,
        earlyBranches,
        options.heldArduinoSnapshots!,
        failedComponentIds,
      )
    : undefined;
  if (earlySlot?.point?.template) {
    for (const entry of earlySlot.point.template.components)
      retainArduinoQualityLayouts(options.operatingPointReuse, entry.fields);
    const result = resultFromArduinoElectricalTemplate(
      earlySlot.point,
      earlySlot.point.template,
      options.heldArduinoSnapshots!,
      simulationTimeMs,
    );
    if (result) return result;
  }
  // L298N devices stamp their resistive H-bridge arms into this same KCL matrix.
  const l298nDevices = hasL298n
    ? document.components
        .filter((component) => isL298n(component) && !failedComponentIds.has(component.id))
        .map((component) => L298N_DC_MODEL.normalize(component))
    : [];
  const linearDcDevices = document.components.flatMap((component) => {
    if (failedComponentIds.has(component.id)) return [];
    const externalWave = externalWaves?.waves.get(component.id);
    const device = preparation?.linearDevices.has(component.id)
      ? preparation.linearDevices.get(component.id)
      : createLinearDcDevice(
          component.componentTypeId === 'signal-generator'
            ? {
                ...component,
                value: externalWave
                  ? sampleL298nExternalSquareVoltage(
                      externalWave,
                      options.l298nExternalSquareSampleTimeMs ??
                        options.l298nPwmSampleTimeMs ??
                        simulationTimeMs,
                    )
                  : signalGeneratorVoltageAt(component, simulationTimeMs),
              }
            : component.componentTypeId === 'multimeter'
              ? {
                  ...component,
                  stateProperties: {
                    ...component.stateProperties,
                    meterFuseBlownRuntime: options.meterFuseBlownById?.[component.id] === true,
                  },
                }
              : component,
        );
    return device ? [device] : [];
  });
  const tmp36Devices =
    preparation?.tmp36Devices ??
    document.components.flatMap((component) => {
      const device = createTmp36DcDevice(component);
      return device ? [device] : [];
    });
  const soilDevices =
    preparation?.soilDevices ??
    document.components.flatMap((component) => {
      const device = createSoilMoistureDevice(component);
      return device ? [device] : [];
    });
  const pirDevices = preparation?.pirDevices ?? createPirSensorDevices(document.components);
  const npnDcDevices = preparation
    ? preparation.npnDevices.filter(
        (device) => !failedComponentIds.has(device.instance.componentId),
      )
    : document.components.flatMap((component) => {
        if (failedComponentIds.has(component.id)) return [];
        const device = createNpnDcDevice(component);
        return device ? [device] : [];
      });
  const pnpDcDevices = preparation
    ? preparation.pnpDevices.filter(
        (device) => !failedComponentIds.has(device.instance.componentId),
      )
    : document.components.flatMap((component) => {
        if (failedComponentIds.has(component.id)) return [];
        const device = createPnpDcDevice(component);
        return device ? [device] : [];
      });
  const capacitors = document.components.filter(
    (component) => isElectrolyticCapacitor(component) && !failedComponentIds.has(component.id),
  );
  const sourceDevices = linearDcDevices.filter(isAnySourceDevice);
  const resistanceMeterDevices = linearDcDevices.filter(isMultimeterResistanceDevice);
  const linearDcDeviceById = new Map(
    linearDcDevices.map((device) => [device.instance.componentId, device] as const),
  );
  const sources = sourceDevices.map((device) => device.instance.component);
  const heldSnapshots = new Map(options.heldArduinoSnapshots);
  if (!options.heldArduinoSnapshots) {
    for (const component of document.components.filter(isArduinoUno)) {
      const state =
        options.arduinoRuntimeStateById?.[component.id] ?? advanceArduinoRuntime('').state;
      heldSnapshots.set(component.id, {
        state,
        diagnostics: [],
        outputs: new Map(Object.entries(state.outputVoltages) as [Terminal, number][]),
        pinModes: new Map(
          Object.entries(state.pinModes) as [Terminal, 'INPUT' | 'INPUT_PULLUP' | 'OUTPUT'][],
        ),
        tones: new Map(
          Object.entries(state.tones).map(([terminal, tone]) => [
            terminal as Terminal,
            {
              terminal: terminal as Terminal,
              frequencyHz: tone!.frequencyHz,
              source: 'tone' as const,
            },
          ]),
        ),
      });
    }
  }
  let inputFailure: SolveResult | undefined;
  const arduinoSnapshots =
    options.heldArduinoSnapshots ??
    new Map(
      document.components
        .filter((component) => isArduinoUno(component) && !failedComponentIds.has(component.id))
        .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .flatMap((component) => {
          const snapshot = arduinoRuntimeSnapshot(
            component,
            simulationTimeMs,
            options.arduinoInputVoltagesById?.[component.id],
            options.arduinoRuntimeStateById?.[component.id],
            (electricalState) => {
              const frozen = heldSnapshots.get(component.id)!;
              heldSnapshots.set(component.id, {
                ...frozen,
                outputs: new Map(electricalState.outputVoltages),
                pinModes: new Map(electricalState.pinModes),
                tones: new Map(
                  [...electricalState.tones].map(([terminal, tone]) => [
                    terminal,
                    { terminal, frequencyHz: tone.frequencyHz, source: 'tone' as const },
                  ]),
                ),
              });
              const sampled = solveCircuitStep(document, {
                ...options,
                simulationTimeMs: electricalState.simulationTimeMs,
                heldArduinoSnapshots: heldSnapshots,
                suppressOscilloscopeTrace: true,
              });
              if (!sampled.solved) inputFailure = sampled;
              return (
                sampled.components.find((entry) => entry.componentId === component.id)
                  ?.terminalVoltages ?? {}
              );
            },
          );
          if (snapshot) heldSnapshots.set(component.id, snapshot);
          return snapshot ? ([[component.id, snapshot]] as const) : [];
        }),
    );
  const controllerState = controllerObservation(arduinoSnapshots, simulationTimeMs);
  const arduinoBranches = earlyBranches ?? branchesForSnapshots(arduinoSnapshots);
  const hcSr04Branches = options.hcSr04RuntimeStateById?.size
    ? document.components.flatMap((component) => {
        if (!isHcSr04(component) || failedComponentIds.has(component.id)) return [];
        const state = options.hcSr04RuntimeStateById?.get(component.id);
        const branch = state ? hcSr04ElectricalBranch(state) : null;
        return branch ? [{ component, ...branch }] : [];
      })
    : [];
  const pingUltrasonicBranches = options.pingUltrasonicRuntimeStateById?.size
    ? document.components.flatMap((component) => {
        if (!isPingUltrasonic(component) || failedComponentIds.has(component.id)) return [];
        const state = options.pingUltrasonicRuntimeStateById?.get(component.id);
        const branch = state ? pingUltrasonicElectricalBranch(state) : null;
        return branch ? [{ component, ...branch }] : [];
      })
    : [];
  const ultrasonicBranches = [...hcSr04Branches, ...pingUltrasonicBranches];
  const ultrasonicBranchByComponent = new Map(
    ultrasonicBranches.map((branch) => [branch.component.id, branch]),
  );
  const empty = (
    status: Exclude<SimulationSolveStatus, 'solved'>,
    iterations = 0,
    numericalResidual = 0,
    numericalTolerance = 0,
  ): SolveResult => ({
    solved: false,
    status,
    current: 0,
    components: [],
    nodes: [],
    diagnostics: diagnostics.map(withDiagnosticAnchors),
    iterations,
    numericalResidual,
    numericalTolerance,
    ...(controllerState ? { controllerState } : {}),
  });

  if (inputFailure) return inputFailure;

  const arduinoProgramChecks =
    preparation?.arduinoProgramChecks ??
    document.components.flatMap((component) => {
      if (!isArduinoUno(component)) return [];
      const source = component.stateProperties?.['arduinoSource'];
      if (typeof source !== 'string') return [];
      return [{ component, diagnostics: analyseArduinoSourceSupport(source) }];
    });
  const unsupportedArduinoPrograms = arduinoProgramChecks.flatMap((entry) => {
    const unsupportedDiagnostics = entry.diagnostics.filter(
      (diagnostic) => diagnostic.status === 'unsupported' && diagnostic.code !== 'syntax-error',
    );
    return unsupportedDiagnostics.length > 0
      ? [{ component: entry.component, diagnostics: unsupportedDiagnostics }]
      : [];
  });
  for (const entry of unsupportedArduinoPrograms) {
    const first = entry.diagnostics[0];
    diagnostics.push({
      code: 'arduino_program_unsupported',
      severity: 'error',
      message: `${entry.component.name ?? entry.component.id}: программа Arduino содержит ${entry.diagnostics.length} неподдерживаемых команд. Первая — строка ${first?.line ?? 1}: ${first?.message ?? 'команда не поддерживается.'}`,
      componentIds: [entry.component.id],
      suggestedAction:
        'Откройте редактор кода и замените команды, отмеченные как неподдерживаемые.',
    });
  }
  if (unsupportedArduinoPrograms.length > 0) return empty('unsupported');

  const malformedArduinoPrograms = arduinoProgramChecks.flatMap((entry) => {
    const syntaxDiagnostics = entry.diagnostics.filter(
      (diagnostic) => diagnostic.code === 'syntax-error',
    );
    return syntaxDiagnostics.length > 0
      ? [{ component: entry.component, diagnostics: syntaxDiagnostics }]
      : [];
  });
  for (const entry of malformedArduinoPrograms) {
    const first = entry.diagnostics[0];
    diagnostics.push({
      code: 'arduino_program_compile_error',
      severity: 'error',
      message: `${entry.component.name ?? entry.component.id}: ошибка программы Arduino в строке ${first?.line ?? 1}. ${first?.message ?? 'Проверьте синтаксис.'}`,
      componentIds: [entry.component.id],
      suggestedAction: 'Исправьте синтаксис программы Arduino и снова запустите моделирование.',
    });
  }
  if (malformedArduinoPrograms.length > 0) return empty('invalid');

  for (const [componentId, snapshot] of arduinoSnapshots) {
    for (const runtimeDiagnostic of snapshot.diagnostics) {
      diagnostics.push({
        code:
          runtimeDiagnostic.code === 'compile_error'
            ? 'arduino_program_compile_error'
            : runtimeDiagnostic.code === 'arithmetic_error'
              ? 'arduino_arithmetic_error'
              : runtimeDiagnostic.code === 'statement_budget_exceeded'
                ? 'arduino_statement_budget_exceeded'
                : 'arduino_loop_advance_budget_exceeded',
        severity: 'error',
        message: runtimeDiagnostic.message,
        componentIds: [componentId],
        suggestedAction:
          runtimeDiagnostic.code === 'compile_error'
            ? 'Исправьте синтаксис программы Arduino и снова запустите моделирование.'
            : runtimeDiagnostic.code === 'arithmetic_error'
              ? 'Проверьте делитель, диапазон числового типа и начальные значения переменных.'
              : 'Остановите бесконечный цикл или уменьшите объём работы за один шаг симуляции.',
      });
    }
  }
  if ([...arduinoSnapshots.values()].some((snapshot) => snapshot.diagnostics.length > 0)) {
    return empty('invalid');
  }

  const invalid =
    preparation?.invalid ??
    document.components.flatMap((component) => {
      const message = propertyError(component);
      return message ? [{ component, message }] : [];
    });
  for (const entry of invalid) {
    diagnostics.push({
      code: 'invalid_property',
      severity: 'error',
      message: `${entry.component.name ?? entry.component.id}: ${entry.message}`,
      componentIds: [entry.component.id],
      suggestedAction: 'Исправьте значение в инспекторе компонента.',
    });
  }
  if (invalid.length > 0) return empty('invalid');
  if (externalWaves?.unresolvedSourceIds.length) {
    diagnostics.push({
      code: 'unsupported_topology',
      severity: 'error',
      message: 'Полупериод прямоугольного сигнала на входе L298N короче 1 мкс.',
      componentIds: externalWaves.unresolvedSourceIds,
      suggestedAction: 'Уменьшите частоту генератора до 500 кГц или ниже.',
    });
    return empty('unsupported');
  }
  const invalidTerminalContracts =
    preparation?.invalidTerminalContracts ??
    document.components.flatMap((component) => {
      const contract = validateElectricalTerminalContract(component);
      return contract.valid ? [] : [{ component, missing: contract.missing }];
    });
  for (const entry of invalidTerminalContracts) {
    diagnostics.push({
      code: 'invalid_terminal_contract',
      severity: 'error',
      message: `${entry.component.name ?? entry.component.id}: отсутствуют обязательные выводы ${entry.missing.join(', ')}.`,
      componentIds: [entry.component.id],
      suggestedAction: 'Восстановите подтверждённый pin map компонента перед моделированием.',
    });
  }
  if (invalidTerminalContracts.length > 0) return empty('invalid');
  const unsupported =
    preparation?.unsupported ?? unsupportedElectricalComponents(document.components);
  if (unsupported.length > 0) {
    diagnostics.push({
      code: 'unsupported_component',
      severity: 'error',
      message: `${unsupported.length} компонент(а) не имеют подтверждённой электрической модели. Расчёт остановлен без вымышленных значений.`,
      componentIds: unsupported.map((component) => component.id),
      suggestedAction:
        'Удалите неподдерживаемый компонент или дождитесь отдельной реализации его модели.',
    });
    return empty('unsupported');
  }
  const directlyShortedSourceIds = new Set<string>();
  for (const source of sources) {
    const positive = netlist.nodeOf.get(
      terminalKey(source.id, logicalTerminal(source, 'a')),
    ) as number;
    const negative = netlist.nodeOf.get(
      terminalKey(source.id, logicalTerminal(source, 'b')),
    ) as number;
    if (positive === negative) directlyShortedSourceIds.add(source.id);
  }
  // Every disconnected electrical island needs its own voltage reference.
  // Using one global reference forces unrelated loose parts and open sources
  // through tiny GMIN paths. That makes an otherwise ordinary circuit badly
  // conditioned: placing a second, unused battery beside a working LED branch
  // used to be enough for harmless floating-point residue to reject the whole
  // simulation. Wires and breadboard groups are already collapsed by the
  // netlist; component terminals join those nets into independent islands.
  const islandParent = new Array<number>(netlist.nodeCount);
  for (let i = 0; i < netlist.nodeCount; i++) islandParent[i] = i;
  const findIsland = (node: number): number => {
    let current = node;
    while (islandParent[current] !== current) {
      const parent = islandParent[current]!;
      islandParent[current] = islandParent[parent]!;
      current = islandParent[current]!;
    }
    return current;
  };
  const joinIsland = (left: number, right: number): void => {
    const leftRoot = findIsland(left);
    const rightRoot = findIsland(right);
    if (leftRoot !== rightRoot) islandParent[rightRoot] = leftRoot;
  };
  for (const component of document.components) {
    if (!isSimulated(component) || failedComponentIds.has(component.id)) continue;
    const uno = isArduinoUno(component);
    const pins = preparation?.terminalNodes.get(component.id);
    let first: number | undefined;
    for (const terminal of terminalsForComponent(component)) {
      const node = pins?.get(terminal) ?? netlist.nodeOf.get(terminalKey(component.id, terminal));
      if (node === undefined) continue;
      // Preserve the observation node of an exposed high-impedance GPIO
      // in its own zero-current island, without adding an equation for GMIN.
      if (
        uno &&
        /^(?:a[0-5]|d(?:[0-9]|1[0-3]))$/.test(terminal) &&
        netlist.terminalsByNode.get(node)?.length === 1 &&
        !arduinoBranches.some(
          (branch) => branch.component.id === component.id && branch.terminal === terminal,
        )
      )
        continue;
      if (first === undefined) first = node;
      else joinIsland(first, node);
    }
  }
  const physicalNodeIndex = (component: SchematicComponent, terminal: Terminal): number =>
    (preparation
      ? preparation.terminalNodes.get(component.id)?.get(terminal)
      : netlist.nodeOf.get(terminalKey(component.id, terminal))) as number;
  // A driven Echo/SIG shares the reference of the rail it switches to, even
  // with no external wire. High-impedance pins have no branch and stay separate.
  for (const { component, terminal, rail } of ultrasonicBranches) {
    joinIsland(physicalNodeIndex(component, terminal), physicalNodeIndex(component, rail));
  }
  const referenceByIsland = new Map<number, number>();
  for (const source of sources) {
    const negative = netlist.nodeOf.get(
      terminalKey(source.id, logicalTerminal(source, 'b')),
    ) as number;
    const island = findIsland(negative);
    if (!referenceByIsland.has(island)) referenceByIsland.set(island, negative);
  }
  for (const branch of arduinoBranches) {
    const ground = netlist.nodeOf.get(terminalKey(branch.component.id, branch.ground));
    if (ground === undefined) continue;
    const island = findIsland(ground);
    if (!referenceByIsland.has(island)) referenceByIsland.set(island, ground);
  }
  // Determine whether external voltage is actually present across both probes,
  // not merely somewhere in the same connected component. For the preflight,
  // the resistance meters become finite-impedance voltmeters, so their own 1 V
  // test sources cannot influence the result. This correctly permits a powered
  // motor loop that touches the measured potentiometer at only one node while
  // still blocking a meter placed across an energised load.
  const resistanceMeterIds = new Set(
    resistanceMeterDevices.map((device) => device.instance.componentId),
  );
  const externalVoltageByResistanceMeterId = new Map<string, number>();
  if (resistanceMeterIds.size > 0) {
    const externalVoltageDocument: ElectronicsDocument = {
      ...document,
      components: document.components.map((component) =>
        resistanceMeterIds.has(component.id)
          ? {
              ...component,
              stateProperties: {
                ...component.stateProperties,
                measurementMode: 'dc-voltage',
              },
            }
          : component,
      ),
    };
    const externalVoltageResult = solveCircuitStep(externalVoltageDocument, options);
    if (externalVoltageResult.solved) {
      for (const componentId of resistanceMeterIds) {
        const probeResult = externalVoltageResult.components.find(
          (component) => component.componentId === componentId,
        );
        externalVoltageByResistanceMeterId.set(
          componentId,
          Math.abs(probeResult?.measuredValue ?? probeResult?.voltageDrop ?? 0),
        );
      }
    }
  }
  const poweredResistanceMeterIds = new Set(
    [...externalVoltageByResistanceMeterId]
      .filter(([, voltage]) => voltage > MULTIMETER_EXTERNAL_VOLTAGE_THRESHOLD_VOLT)
      .map(([componentId]) => componentId),
  );
  const activeResistanceMeterDevices = resistanceMeterDevices.filter(
    (device) => !poweredResistanceMeterIds.has(device.instance.componentId),
  );
  if (
    sources.length === 0 &&
    arduinoBranches.length === 0 &&
    capacitors.length === 0 &&
    activeResistanceMeterDevices.length === 0 &&
    failedComponentIds.size === 0
  ) {
    diagnostics.push({
      code: 'no_source',
      severity: 'error',
      message: 'В схеме нет источника постоянного напряжения.',
      suggestedAction: 'Добавьте источник и соедините замкнутую цепь.',
    });
    return empty('invalid');
  }
  for (const device of activeResistanceMeterDevices) {
    const common = netlist.nodeOf.get(
      terminalKey(device.instance.component.id, logicalTerminal(device.instance.component, 'b')),
    );
    if (common === undefined) continue;
    const island = findIsland(common);
    if (!referenceByIsland.has(island)) referenceByIsland.set(island, common);
  }
  for (let node = 0; node < netlist.nodeCount; node += 1) {
    const island = findIsland(node);
    if (!referenceByIsland.has(island)) referenceByIsland.set(island, node);
  }
  const referenceNodes = new Set(referenceByIsland.values());

  const nodeVariables = new Map<number, number>();
  for (let node = 0; node < netlist.nodeCount; node += 1) {
    if (!referenceNodes.has(node)) nodeVariables.set(node, nodeVariables.size);
  }
  const nodeVariableCount = nodeVariables.size;
  const nodeIndex = (component: SchematicComponent, terminal: LogicalTerminal): number =>
    netlist.nodeOf.get(terminalKey(component.id, logicalTerminal(component, terminal))) as number;
  const heldCapacitors = options.holdCapacitorVoltages
    ? document.components.filter(
        (component) => isElectrolyticCapacitor(component) && !failedComponentIds.has(component.id),
      )
    : [];
  const capacitorConstraints = planCapacitorConstraints(
    heldCapacitors.map((component) => {
      const parameters = capacitorParameters(component);
      return {
        componentId: component.id,
        positiveNode: nodeIndex(component, 'a'),
        negativeNode: nodeIndex(component, 'b'),
        capacitanceFarad: parameters.capacitanceFarad,
        voltageVolt:
          options.capacitorPreviousVoltageById?.[component.id] ?? parameters.initialVoltageVolt,
      };
    }),
  );
  if (!capacitorConstraints) {
    diagnostics.push({
      code: 'conflicting_sources',
      severity: 'error',
      componentIds: heldCapacitors.map((component) => component.id),
      message: 'Сохранённые напряжения конденсаторов противоречат соединениям цепи.',
      suggestedAction:
        'Проверьте начальные напряжения, полярность и короткие замыкания: заряд не может измениться мгновенно.',
    });
    return empty('invalid');
  }
  const stampedVoltageSourceComponents = [
    ...sources,
    ...activeResistanceMeterDevices.map((device) => device.instance.component),
    ...heldCapacitors.filter((component) => capacitorConstraints.independentIds.has(component.id)),
  ];
  const size = nodeVariableCount + stampedVoltageSourceComponents.length;
  const observationRouting = preparation?.observationRouting;
  const diodeBranches = observationRouting
    ? observationRouting.nonlinearBranches.filter(
        (branch) => !failedComponentIds.has(branch.component.id),
      )
    : document.components.flatMap((component) =>
        failedComponentIds.has(component.id) ? [] : nonlinearDcBranchesForComponent(component),
      );
  const diodeBranchesByComponent = observationRouting
    ? failedComponentIds.size === 0
      ? observationRouting.nonlinearBranchesByComponent
      : branchesByComponent(diodeBranches)
    : undefined;
  // Arduino stamps depend on this solve's snapshot; never put them in preparation.
  const arduinoBranchesByComponent = observationRouting
    ? branchesByComponent(arduinoBranches)
    : undefined;
  const branchKey = (branch: NonlinearDcBranch): string =>
    observationRouting
      ? (observationRouting.nonlinearBranchKeys.get(branch) as string)
      : nonlinearBranchKey(branch);
  const diodeStates = new Map<string, boolean>();
  const diodeSegmentIndices = new Map<string, number>();
  const regulatedSupplyModes = new Map<string, RegulatedPowerSupplyMode>(
    sourceDevices
      .filter(isRegulatedPowerSupplyDevice)
      .map((device) => [
        device.instance.componentId,
        device.instance.parameters.outputEnabled ? 'cv' : 'off',
      ]),
  );
  const transistorModels = document.components.flatMap((component) => {
    if (failedComponentIds.has(component.id)) return [];
    const model = transistorModel(component);
    return model ? [model] : [];
  });
  const transistorRegions = new Map<string, TransistorOperatingRegion>();
  const fetOverdrives = new Map<string, number>();
  const fetDrops = new Map<string, number>();
  const l298nStates = new Map<string, L298nIterationState>(
    l298nDevices.map((device) => [
      device.componentId,
      L298N_DC_MODEL.initialIterationState(device),
    ]),
  );
  const tmp36States = new Map<string, Tmp36State>(
    tmp36Devices.map((device) => [
      device.instance.componentId,
      device.model.initialIterationState(device.instance),
    ]),
  );
  const pirStates = initialPirSensorStates(pirDevices);
  const npnIterationStates = new Map<string, NpnIterationState>(
    npnDcDevices.map((device) => {
      const initial = device.model.initialIterationState(device.instance);
      const previousRegion = options.bjtPreviousRegionById?.[device.instance.componentId];
      return [
        device.instance.componentId,
        previousRegion ? { ...initial, region: previousRegion } : initial,
      ];
    }),
  );
  const pnpIterationStates = new Map<string, PnpIterationState>(
    pnpDcDevices.map((device) => {
      const initial = device.model.initialIterationState(device.instance);
      const previousRegion = options.bjtPreviousRegionById?.[device.instance.componentId];
      return [
        device.instance.componentId,
        previousRegion ? { ...initial, region: previousRegion } : initial,
      ];
    }),
  );
  // Start nonlinear junctions open. A real forward voltage discovered by the
  // first linear solve turns them on; an isolated LED must not create its own
  // artificial voltage across otherwise floating terminals.
  for (const branch of diodeBranches) {
    const key = branchKey(branch);
    diodeStates.set(key, false);
    diodeSegmentIndices.set(key, 0);
  }
  for (const transistor of transistorModels) {
    transistorRegions.set(transistor.component.id, 'cutoff');
    fetOverdrives.set(transistor.component.id, 0);
  }

  let solution: number[] | null = null;
  let converged = false;
  let iterations = 1;
  let finalMatrix: number[][] | null = null;
  let finalRhs: number[] | null = null;
  const maxIterations = document.simulation.maxIterations;
  const voltageFrom = (values: number[], node: number): number =>
    referenceNodes.has(node) ? 0 : (values[nodeVariables.get(node) as number] as number);
  const l298nDriveContext = {
    document,
    nodeOf: netlist.nodeOf,
    sources,
    arduinoBranches,
    failedComponentIds,
    logicalNode: nodeIndex,
    physicalNode: physicalNodeIndex,
  };
  const resolveL298nInputDrive =
    l298nDevices.length === 0 ? undefined : createL298nInputDriveResolver(l298nDriveContext);
  const resolveL298nLogicSource =
    l298nDevices.length === 0 ? undefined : createL298nLogicSourceResolver(l298nDriveContext);
  const l298nConnectedTerminals =
    l298nDevices.length === 0
      ? undefined
      : new Map(
          l298nDevices.map(
            ({ component }) =>
              [
                component.id,
                new Set(
                  terminalsForComponent(component).filter(
                    (pin) =>
                      (netlist.terminalsByNode.get(physicalNodeIndex(component, pin))?.length ??
                        0) > 1,
                  ),
                ),
              ] as const,
          ),
        );
  const l298nOperatingPoint = (
    component: SchematicComponent,
    values: number[],
  ): L298nOperatingPoint => {
    const terminals = terminalsForComponent(component);
    const held = options.heldStartFailures?.find((e) => e.componentId === component.id);
    return {
      ...(held ? { heldStartInputs: held.inputs } : {}),
      terminalVoltages: Object.fromEntries(
        terminals.map((terminal) => [
          terminal,
          voltageFrom(values, physicalNodeIndex(component, terminal)),
        ]),
      ),
      drivenTerminals: resolveL298nInputDrive?.(component, terminals) ?? new Set<Terminal>(),
      connectedTerminals: l298nConnectedTerminals!.get(component.id)!,
      externalLogicSourcePresent:
        resolveL298nLogicSource?.(component, (other, terminal) =>
          voltageFrom(values, physicalNodeIndex(other, terminal)),
        ) ?? false,
    };
  };

  const pointSlot = earlyBranches
    ? earlySlot
    : options.operatingPointReuse?.(
        document,
        arduinoBranches,
        arduinoSnapshots,
        failedComponentIds,
      );
  const reusedPoint = pointSlot?.point;
  if (reusedPoint) {
    solution = reusedPoint.solution;
    finalMatrix = reusedPoint.matrix;
    finalRhs = reusedPoint.rhs;
    iterations = reusedPoint.iterations;
    converged = true;
    for (const [key, value] of reusedPoint.diodeStates) diodeStates.set(key, value);
    for (const [key, value] of reusedPoint.diodeSegments) diodeSegmentIndices.set(key, value);
  }
  // Only motors with a starting threshold or an opposing load have a
  // voltage-dependent companion. Recheck the active region before accepting
  // a step so the winding and the supply use the same current.
  const checkMotorRegions: ((values: number[]) => boolean)[] = [];
  for (; !reusedPoint && iterations <= maxIterations; iterations += 1) {
    checkMotorRegions.length = 0;
    const matrix = Array.from({ length: size }, () => Array<number>(size).fill(0));
    const rhs = Array<number>(size).fill(0);
    const stampConductance = (left: number, right: number, conductance: number): void => {
      const li = nodeVariables.get(left);
      const ri = nodeVariables.get(right);
      if (li !== undefined) matrix[li]![li] += conductance;
      if (ri !== undefined) matrix[ri]![ri] += conductance;
      if (li !== undefined && ri !== undefined) {
        matrix[li]![ri] -= conductance;
        matrix[ri]![li] -= conductance;
      }
    };
    const stampOffset = (left: number, right: number, current: number): void => {
      const li = nodeVariables.get(left);
      const ri = nodeVariables.get(right);
      if (li !== undefined) rhs[li] += current;
      if (ri !== undefined) rhs[ri] -= current;
    };
    const stampVccs = (
      outputPositive: number,
      outputNegative: number,
      controlPositive: number,
      controlNegative: number,
      transconductance: number,
    ): void => {
      const op = nodeVariables.get(outputPositive);
      const on = nodeVariables.get(outputNegative);
      const cp = nodeVariables.get(controlPositive);
      const cn = nodeVariables.get(controlNegative);
      if (op !== undefined && cp !== undefined) matrix[op]![cp] += transconductance;
      if (op !== undefined && cn !== undefined) matrix[op]![cn] -= transconductance;
      if (on !== undefined && cp !== undefined) matrix[on]![cp] -= transconductance;
      if (on !== undefined && cn !== undefined) matrix[on]![cn] += transconductance;
    };
    const sourcePositionById = new Map(
      stampedVoltageSourceComponents.map((source, index) => [source.id, index]),
    );
    const modelStampContext: DcStampContext = {
      node(component, terminal) {
        return nodeIndex(component, terminal as LogicalTerminal);
      },
      stampConductance,
      stampVoltageSource(componentId, positive, negative, voltage, seriesResistance) {
        const sourcePosition = sourcePositionById.get(componentId);
        if (sourcePosition === undefined) return;
        const row = nodeVariableCount + sourcePosition;
        const positiveIndex = nodeVariables.get(positive);
        const negativeIndex = nodeVariables.get(negative);
        if (positiveIndex !== undefined) {
          matrix[positiveIndex]![row] += 1;
          matrix[row]![positiveIndex] += 1;
        }
        if (negativeIndex !== undefined) {
          matrix[negativeIndex]![row] -= 1;
          matrix[row]![negativeIndex] -= 1;
        }
        matrix[row]![row] -= seriesResistance;
        rhs[row] = voltage;
      },
    };
    const iterativeStampContext: IterativeDcStampContext = {
      node(component, terminal) {
        return physicalNodeIndex(component, terminal);
      },
      stampConductance,
      stampOffset,
      stampVccs,
    };

    for (const variable of nodeVariables.values()) matrix[variable]![variable] += GMIN;
    for (const branch of arduinoBranches) {
      const positive = physicalNodeIndex(branch.component, branch.terminal);
      const ground = physicalNodeIndex(branch.component, branch.ground);
      const conductance = 1 / branch.resistanceOhm;
      stampConductance(positive, ground, conductance);
      stampOffset(positive, ground, conductance * branch.targetVoltage);
    }
    // An ultrasonic output is a passive switch to the actual supply/ground
    // rail. The same branch below supplies its signed terminal observation.
    for (const branch of ultrasonicBranches) {
      stampConductance(
        physicalNodeIndex(branch.component, branch.terminal),
        physicalNodeIndex(branch.component, branch.rail),
        1 / branch.resistanceOhm,
      );
    }
    for (const component of document.components) {
      if (failedComponentIds.has(component.id)) continue;
      if (
        isArduinoUno(component) ||
        isHcSr04(component) ||
        isPingUltrasonic(component) ||
        isServoMotor(component) ||
        isL298n(component)
      )
        continue;
      if (!isSimulated(component) || component.kind === 'source') continue;
      if (['led', 'diode', 'rgb-led', 'seven-segment', 'transistor'].includes(component.kind))
        continue;
      const a = nodeIndex(component, 'a');
      const b = nodeIndex(component, 'b');
      if (component.kind === 'resistor') continue;
      if (component.kind === 'photoresistor') {
        const resistanceOhm =
          photoresistorLight?.get(component.id)?.resistanceOhm ??
          photoresistorResistanceOhm(component);
        stampConductance(a, b, 1 / resistanceOhm);
      } else if (component.kind === 'piezo') {
        stampConductance(a, b, 1 / piezoDcResistanceOhm(component));
      } else if (component.kind === 'lamp') {
        const temperatureCelsius =
          options.lampTemperatureById?.[component.id] ?? INCANDESCENT_LAMP_PROFILE.ambientCelsius;
        stampConductance(a, b, 1 / incandescentLampResistanceOhm(temperatureCelsius));
      } else if (isBrushedMotor(component)) {
        const external = options.externalShaft;
        if (external?.winding.componentId === component.id) {
          const companion = external.prepared?.companion;
          if (companion) {
            stampConductance(a, b, companion.conductanceSiemens);
            stampOffset(a, b, companion.historyCurrentAmp);
          } else if (options.holdMotorStates) {
            stampOffset(a, b, -external.winding.currentAmp);
          }
          continue;
        }
        const profile = brushedMotorProfile(component);
        const previousState = options.motorPreviousStateById?.[component.id];
        if (!profile || !previousState) continue;
        if (options.holdMotorStates) {
          stampOffset(a, b, -previousState.currentAmp);
          continue;
        }
        const input = brushedMotorStepInput(
          component,
          solution ? voltageFrom(solution, a) - voltageFrom(solution, b) : 0,
          options.transientStepSeconds ?? TRANSIENT_INITIAL_SAMPLE_MS / 1_000,
        );
        const companion = brushedMotorCompanion(profile, previousState, input);
        if (profile.startingVoltageMin || input.outputLoadTorqueNewtonMeter)
          checkMotorRegions.push((values) =>
            motorStampNeedsUpdate(
              profile,
              previousState,
              input,
              voltageFrom(values, a) - voltageFrom(values, b),
            ),
          );
        stampConductance(a, b, companion.conductanceSiemens);
        stampOffset(a, b, companion.historyCurrentAmp);
      } else if (isElectrolyticCapacitor(component)) {
        const parameters = capacitorParameters(component);
        const previousVoltage =
          options.capacitorPreviousVoltageById?.[component.id] ?? parameters.initialVoltageVolt;
        if (options.holdCapacitorVoltages) {
          modelStampContext.stampVoltageSource(component.id, a, b, previousVoltage, 0);
          continue;
        }
        const companion = capacitorCompanion(
          parameters,
          previousVoltage,
          options.transientStepSeconds ?? TRANSIENT_INITIAL_SAMPLE_MS / 1_000,
        );
        stampConductance(a, b, companion.conductanceSiemens);
        stampOffset(a, b, companion.historyCurrentAmp);
      } else if (component.kind === 'switch') {
        if (switchContactClosed(component)) {
          stampConductance(a, b, 1 / CLOSED_RESISTANCE);
        }
      } else if (component.kind === 'button') {
        if (component.state === true) stampConductance(a, b, 1 / CLOSED_RESISTANCE);
      } else if (component.kind === 'potentiometer') {
        const wiper = nodeIndex(component, 'wiper');
        const position = component.wiperPosition ?? 0.5;
        stampConductance(a, wiper, 1 / Math.max(CLOSED_RESISTANCE, component.value * position));
        stampConductance(
          wiper,
          b,
          1 / Math.max(CLOSED_RESISTANCE, component.value * (1 - position)),
        );
      }
    }

    for (const device of linearDcDevices.filter(isResistorDevice)) {
      device.model.stampDc(modelStampContext, device.instance);
    }
    for (const device of linearDcDevices.filter(isMultimeterDcVoltageDevice)) {
      device.model.stampDc(modelStampContext, device.instance);
    }
    for (const device of linearDcDevices.filter(isMultimeterDcCurrentDevice)) {
      device.model.stampDc(modelStampContext, device.instance);
    }
    for (const device of linearDcDevices.filter(isOscilloscopeDevice)) {
      device.model.stampDc(modelStampContext, device.instance);
    }
    for (const device of activeResistanceMeterDevices) {
      device.model.stampDc(modelStampContext, device.instance);
    }

    for (const branch of diodeBranches) {
      const anode = physicalNodeIndex(branch.component, branch.anode);
      const cathode = physicalNodeIndex(branch.component, branch.cathode);
      const key = branchKey(branch);
      const active = diodeStates.get(key) === true;
      if (active) {
        const segment = nonlinearSegmentAt(branch, diodeSegmentIndices.get(key) ?? 0);
        const conductance = 1 / segment.dynamicResistanceOhm;
        stampConductance(anode, cathode, conductance);
        stampOffset(anode, cathode, conductance * segment.kneeVoltage);
      } else {
        stampConductance(anode, cathode, GMIN);
      }
    }

    for (const device of soilDevices)
      device.model.stampDc(iterativeStampContext, device.instance, null);
    stampPirSensorDevices(iterativeStampContext, pirDevices, pirStates);
    for (const device of tmp36Devices) {
      device.model.stampDc(
        iterativeStampContext,
        device.instance,
        tmp36States.get(device.instance.componentId)!,
      );
    }
    for (const device of npnDcDevices) {
      device.model.stampDc(
        iterativeStampContext,
        device.instance,
        npnIterationStates.get(device.instance.componentId) ??
          device.model.initialIterationState(device.instance),
      );
    }
    for (const device of pnpDcDevices) {
      device.model.stampDc(
        iterativeStampContext,
        device.instance,
        pnpIterationStates.get(device.instance.componentId) ??
          device.model.initialIterationState(device.instance),
      );
    }

    for (const transistor of transistorModels) {
      const region = transistorRegions.get(transistor.component.id) ?? 'cutoff';
      const drain = physicalNodeIndex(transistor.component, transistor.drain);
      const source = physicalNodeIndex(transistor.component, transistor.source);
      const gate = physicalNodeIndex(transistor.component, transistor.gate);
      if (region === 'cutoff') {
        stampConductance(drain, source, GMIN);
        continue;
      }
      const overdrive = Math.max(0, fetOverdrives.get(transistor.component.id) ?? 0);
      // Linearise the same piecewise channel law used by the observer.
      // A fixed parallel conductance would bypass a high-impedance load.
      const k = transistor.transconductanceFactor;
      const vgs = transistor.thresholdVoltage + overdrive;
      if (region === 'active') {
        const gm = 2 * k * overdrive;
        stampVccs(drain, source, gate, source, gm);
        stampOffset(drain, source, gm * vgs - k * overdrive * overdrive);
      } else {
        const gm = k * Math.max(0, Math.min(overdrive, fetDrops.get(transistor.component.id) ?? 0));
        stampConductance(drain, source, k * overdrive);
        stampVccs(drain, source, gate, source, gm);
        stampOffset(drain, source, gm * vgs);
      }
    }

    for (const device of l298nDevices) {
      L298N_DC_MODEL.stampDc(iterativeStampContext, device, l298nStates.get(device.componentId)!);
    }

    for (const device of sourceDevices) {
      if (isRegulatedPowerSupplyDevice(device)) {
        const mode = regulatedSupplyModes.get(device.instance.componentId) ?? 'off';
        const stamp = regulatedPowerSupplyStampForMode(device.instance, mode);
        modelStampContext.stampVoltageSource(
          device.instance.componentId,
          modelStampContext.node(device.instance.component, 'a'),
          modelStampContext.node(device.instance.component, 'b'),
          stamp.emfVolt,
          stamp.seriesResistanceOhm,
        );
      } else if (isFunctionGeneratorDevice(device)) {
        device.model.stampDc(modelStampContext, device.instance);
      } else {
        device.model.stampDc(modelStampContext, device.instance);
      }
    }

    finalMatrix = matrix;
    finalRhs = rhs;
    solution = solveLinear(matrix, rhs);
    if (!solution) break;
    let changed = checkMotorRegions.some((needsUpdate) => needsUpdate(solution!));
    for (const device of sourceDevices.filter(isRegulatedPowerSupplyDevice)) {
      const sourcePosition = sourcePositionById.get(device.instance.componentId);
      if (sourcePosition === undefined) continue;
      const previousMode = regulatedSupplyModes.get(device.instance.componentId) ?? 'off';
      const deliveredCurrentAmp = -(solution[nodeVariableCount + sourcePosition] ?? 0);
      const outputVoltageVolt =
        voltageFrom(solution, modelStampContext.node(device.instance.component, 'a')) -
        voltageFrom(solution, modelStampContext.node(device.instance.component, 'b'));
      const nextMode = nextRegulatedPowerSupplyMode(
        device.instance,
        previousMode,
        deliveredCurrentAmp,
        outputVoltageVolt,
      );
      if (nextMode !== previousMode) {
        regulatedSupplyModes.set(device.instance.componentId, nextMode);
        changed = true;
      }
    }
    for (const branch of diodeBranches) {
      const key = branchKey(branch);
      const segmentIndex = diodeSegmentIndices.get(key) ?? 0;
      const segment = nonlinearSegmentAt(branch, segmentIndex);
      const drop =
        voltageFrom(solution, physicalNodeIndex(branch.component, branch.anode)) -
        voltageFrom(solution, physicalNodeIndex(branch.component, branch.cathode));
      // An active companion stamps (drop - knee) / resistance. Below the
      // knee it would inject a negative forward current that observation clips.
      const next = drop >= segment.kneeVoltage;
      if (next !== diodeStates.get(key)) {
        diodeStates.set(key, next);
        changed = true;
      }
      const current =
        diodeStates.get(key) === true
          ? Math.max(0, (drop - segment.kneeVoltage) / segment.dynamicResistanceOhm)
          : 0;
      const nextSegmentIndex = nonlinearSegmentIndex(branch, current);
      if (nextSegmentIndex !== segmentIndex) {
        diodeSegmentIndices.set(key, nextSegmentIndex);
        changed = true;
      }
    }
    for (const device of tmp36Devices) {
      const component = device.instance.component;
      const ground = voltageFrom(solution, physicalNodeIndex(component, 'pin-3'));
      const evaluated = device.model.evaluateIteration(
        device.instance,
        tmp36States.get(component.id)!,
        {
          supplyVolt: voltageFrom(solution, physicalNodeIndex(component, 'pin-1')) - ground,
          outputVolt: voltageFrom(solution, physicalNodeIndex(component, 'pin-2')) - ground,
        },
      );
      tmp36States.set(component.id, evaluated.state);
      if (evaluated.changed) changed = true;
    }
    changed ||= evaluatePirSensorDevices(pirDevices, pirStates, (component, terminal) =>
      voltageFrom(solution!, physicalNodeIndex(component, terminal)),
    );
    for (const device of l298nDevices) {
      const previous = l298nStates.get(device.componentId)!;
      const next = L298N_DC_MODEL.evaluateIteration(
        device,
        previous,
        l298nOperatingPoint(device.component, solution),
      );
      l298nStates.set(device.componentId, next.state);
      if (next.changed) changed = true;
    }
    for (const device of npnDcDevices) {
      const component = device.instance.component;
      const previous =
        npnIterationStates.get(device.instance.componentId) ??
        device.model.initialIterationState(device.instance);
      const operatingPoint: NpnOperatingPoint = {
        baseEmitterDropVolt:
          voltageFrom(solution, physicalNodeIndex(component, device.instance.parameters.base)) -
          voltageFrom(solution, physicalNodeIndex(component, device.instance.parameters.emitter)),
        collectorEmitterDropVolt:
          voltageFrom(
            solution,
            physicalNodeIndex(component, device.instance.parameters.collector),
          ) -
          voltageFrom(solution, physicalNodeIndex(component, device.instance.parameters.emitter)),
      };
      const evaluated = device.model.evaluateIteration(device.instance, previous, operatingPoint);
      npnIterationStates.set(device.instance.componentId, evaluated.state);
      if (evaluated.changed) changed = true;
    }
    for (const device of pnpDcDevices) {
      const component = device.instance.component;
      const previous =
        pnpIterationStates.get(device.instance.componentId) ??
        device.model.initialIterationState(device.instance);
      const operatingPoint: PnpOperatingPoint = {
        baseEmitterDropVolt:
          voltageFrom(solution, physicalNodeIndex(component, device.instance.parameters.emitter)) -
          voltageFrom(solution, physicalNodeIndex(component, device.instance.parameters.base)),
        collectorEmitterDropVolt:
          voltageFrom(solution, physicalNodeIndex(component, device.instance.parameters.emitter)) -
          voltageFrom(solution, physicalNodeIndex(component, device.instance.parameters.collector)),
      };
      const evaluated = device.model.evaluateIteration(device.instance, previous, operatingPoint);
      pnpIterationStates.set(device.instance.componentId, evaluated.state);
      if (evaluated.changed) changed = true;
    }
    for (const transistor of transistorModels) {
      const currentRegion = transistorRegions.get(transistor.component.id) ?? 'cutoff';
      const gateVoltage = voltageFrom(
        solution,
        physicalNodeIndex(transistor.component, transistor.gate),
      );
      const drainVoltage = voltageFrom(
        solution,
        physicalNodeIndex(transistor.component, transistor.drain),
      );
      const sourceVoltage = voltageFrom(
        solution,
        physicalNodeIndex(transistor.component, transistor.source),
      );
      const overdrive = gateVoltage - sourceVoltage - transistor.thresholdVoltage;
      const drainSourceDrop = drainVoltage - sourceVoltage;
      const previousOverdrive = fetOverdrives.get(transistor.component.id) ?? 0;
      fetOverdrives.set(transistor.component.id, Math.max(0, overdrive));
      fetDrops.set(transistor.component.id, drainSourceDrop);
      const nextRegion: TransistorOperatingRegion =
        overdrive <= 1e-9 ||
        netlist.terminalsByNode
          .get(physicalNodeIndex(transistor.component, transistor.gate))
          ?.every(
            (key) =>
              key === terminalKey(transistor.component.id, transistor.gate) ||
              isConductorKey(document, key),
          )
          ? 'cutoff'
          : drainSourceDrop >= overdrive
            ? 'active'
            : 'ohmic';
      if (
        nextRegion !== currentRegion ||
        (nextRegion !== 'cutoff' && Math.abs(previousOverdrive - overdrive) > 1e-9)
      ) {
        transistorRegions.set(transistor.component.id, nextRegion);
        changed = true;
      }
    }
    if (!changed) {
      converged = true;
      break;
    }
  }

  if (!solution || !converged) {
    diagnostics.push({
      code: 'nonconvergent_topology',
      severity: 'error',
      message: 'DC-расчёт не сошёлся для этой топологии.',
      suggestedAction: 'Проверьте источники, короткие замыкания и полярность диодов.',
    });
    return empty('nonconvergent', iterations);
  }

  const { numericalResidual, numericalTolerance } = electricalNumericalQuality(
    solution,
    finalMatrix,
    finalRhs,
  );
  if (!Number.isFinite(numericalResidual) || numericalResidual > numericalTolerance) {
    diagnostics.push({
      code: 'numerical_instability',
      severity: 'error',
      message: 'Численная невязка DC-расчёта превышает допустимый предел.',
      suggestedAction: 'Проверьте источники, экстремальные сопротивления и короткие замыкания.',
    });
    return empty('nonconvergent', iterations, numericalResidual, numericalTolerance);
  }

  const voltageAt = (component: SchematicComponent, terminal: LogicalTerminal): number =>
    voltageFrom(solution as number[], nodeIndex(component, terminal));
  const physicalVoltageAt = (component: SchematicComponent, terminal: Terminal): number => {
    const node = physicalNodeIndex(component, terminal);
    return node === undefined ? 0 : voltageFrom(solution as number[], node);
  };
  const l298nObservations = new Map<string, L298nObservation>(
    l298nDevices.map((device) => [
      device.componentId,
      L298N_DC_MODEL.observe(
        device,
        l298nStates.get(device.componentId)!,
        l298nOperatingPoint(device.component, solution!),
      ),
    ]),
  );
  let rejectedL298n = false;
  for (const device of l298nDevices) {
    const value = l298nObservations.get(device.componentId)!;
    if (!value.unsupported && !value.motorPowered) {
      const connected = l298nConnectedTerminals?.get(device.componentId);
      const vs =
        physicalVoltageAt(device.component, '+12V') - physicalVoltageAt(device.component, 'GND');
      if (
        connected?.has('+12V') &&
        connected.has('GND') &&
        vs > 0 &&
        vs < L298N_BOARD_PROFILE.motorOperatingMinimumVolt
      )
        diagnostics.push({
          code: 'l298n_logic_supply',
          severity: 'warning',
          componentIds: [device.componentId],
          message: 'L298N: на VS меньше 4,5 В. Проверьте источник питания двигателей и общий GND.',
        });
      continue;
    }
    if (!value.unsupported && value.logicPowered) continue;
    if (!value.unsupported) {
      diagnostics.push({
        code: 'l298n_logic_supply',
        severity: 'warning',
        componentIds: [device.componentId],
        message: l298nStates.get(device.componentId)!.supplyCollapsed
          ? 'L298N: при пуске просело питание. Проверьте батарейки и ограничение тока источника.'
          : device.parameters.regulatorJumperInstalled
            ? device.parameters.lowDropoutRegulator
              ? 'L298N: логике требуется не менее 4,5 В под нагрузкой. Проверьте питание VS, перемычку 5V_EN и общий GND.'
              : 'L298N: для 78M05 требуется 7–12 В на +12V. Для учебного модуля с 4 × AA выберите LDO.'
            : 'L298N: логика без питания. Подайте внешние 5 В на +5V и соедините минус источника с GND драйвера.',
      });
      continue;
    }
    const state = l298nStates.get(device.componentId)!;
    const point = l298nOperatingPoint(device.component, solution!);
    const missing = l298nUnresolvedInputs(device.parameters, state.channelA, state.channelB, point);
    // Only canonical bootstrap/setup GPIO may be temporarily undriven.
    if (
      !value.overCurrent &&
      !state.regulatorConflict &&
      !state.voltageOutOfRange &&
      options.clockedArduinoInputs &&
      options.heldArduinoSnapshots &&
      missing.length &&
      missing.every((pin) => !point.drivenTerminals.has(pin)) &&
      l298nArduinoSetupHighImpedance(
        device.component,
        missing,
        document,
        netlist.nodeOf,
        options.heldArduinoSnapshots,
        simulationTimeMs,
        failedComponentIds,
      )
    )
      continue;
    rejectedL298n = true;
    diagnostics.push({
      code: 'unsupported_topology',
      severity: 'error',
      message: l298nFailureMessage(
        device.parameters,
        state,
        point,
        value,
        physicalNodeIndex(device.component, '+5V') === physicalNodeIndex(device.component, '+12V'),
      ),
      componentIds: [device.componentId],
    });
  }
  if (rejectedL298n) return empty('unsupported', iterations, numericalResidual, numericalTolerance);
  const sourceCurrents = new Map<string, number>();
  for (const [position, source] of stampedVoltageSourceComponents.entries()) {
    sourceCurrents.set(source.id, solution[nodeVariableCount + position] as number);
  }
  const heldCapacitorCurrents = recoverCapacitorCurrents(capacitorConstraints, sourceCurrents);
  if (!heldCapacitorCurrents) {
    diagnostics.push({
      code: 'numerical_instability',
      severity: 'error',
      componentIds: heldCapacitors.map((component) => component.id),
      message: 'Не удалось согласовать токи конденсаторов с балансом токов в узлах.',
      suggestedAction: 'Проверьте ёмкости и соединения цепи.',
    });
    return empty('nonconvergent', iterations, numericalResidual, numericalTolerance);
  }
  const currentDeliveredByArduinoBranch = (branch: (typeof arduinoBranches)[number]): number => {
    const measured =
      physicalVoltageAt(branch.component, branch.terminal) -
      physicalVoltageAt(branch.component, branch.ground);
    return (branch.targetVoltage - measured) / branch.resistanceOhm;
  };
  const resultForBranch = (branch: NonlinearDcBranch) => {
    const key = branchKey(branch);
    const segment = nonlinearSegmentAt(branch, diodeSegmentIndices.get(key) ?? 0);
    const voltageDrop =
      physicalVoltageAt(branch.component, branch.anode) -
      physicalVoltageAt(branch.component, branch.cathode);
    const current = diodeStates.get(key)
      ? Math.max(0, (voltageDrop - segment.kneeVoltage) / segment.dynamicResistanceOhm)
      : 0;
    return {
      voltageDrop,
      current,
      conducting: diodeStates.get(key) === true,
      brightness: branch.emitsLight ? ledBrightness(current, branch) : 0,
    };
  };
  const tmp36Results = new Map<string, Tmp36Observation>(
    tmp36Devices.map((device) => {
      const component = device.instance.component;
      const ground = physicalVoltageAt(component, 'pin-3');
      return [
        component.id,
        device.model.observe(device.instance, tmp36States.get(component.id)!, {
          supplyVolt: physicalVoltageAt(component, 'pin-1') - ground,
          outputVolt: physicalVoltageAt(component, 'pin-2') - ground,
        }),
      ];
    }),
  );
  const soilResults = new Map<string, SoilObservation>(
    soilDevices.map((device) => {
      const component = device.instance.component;
      const ground = physicalVoltageAt(component, 'gnd');
      return [
        component.id,
        device.model.observe(device.instance, null, {
          supplyVolt: physicalVoltageAt(component, 'vcc') - ground,
          outputVolt: physicalVoltageAt(component, 'signal') - ground,
        }),
      ];
    }),
  );
  const pirResults = observePirSensorDevices(pirDevices, pirStates, physicalVoltageAt);
  const npnResultById = new Map<string, TransistorOperatingResult>(
    npnDcDevices.map((device) => {
      const component = device.instance.component;
      const state =
        npnIterationStates.get(device.instance.componentId) ??
        device.model.initialIterationState(device.instance);
      const observation = device.model.observe(device.instance, state, {
        baseEmitterDropVolt:
          physicalVoltageAt(component, device.instance.parameters.base) -
          physicalVoltageAt(component, device.instance.parameters.emitter),
        collectorEmitterDropVolt:
          physicalVoltageAt(component, device.instance.parameters.collector) -
          physicalVoltageAt(component, device.instance.parameters.emitter),
      });
      return [
        device.instance.componentId,
        {
          operatingRegion: observation.operatingRegion,
          baseEmitterDrop: observation.baseEmitterDropVolt,
          collectorEmitterDrop: observation.collectorEmitterDropVolt,
          baseCurrent: observation.baseCurrentAmp,
          collectorCurrent: observation.collectorCurrentAmp,
          emitterCurrent: observation.emitterCurrentAmp,
          currentGain: observation.nominalCurrentGain,
          maxCollectorCurrent: observation.maxCollectorCurrentAmp,
          power: observation.powerWatt,
          effectiveCurrentGain: observation.effectiveCurrentGain,
          earlyVoltage: observation.earlyVoltageVolt,
          maxPower: observation.maxPowerWatt,
          currentUtilizationPercent: observation.currentUtilizationPercent,
          powerUtilizationPercent: observation.powerUtilizationPercent,
          stressState: observation.stressState,
          terminalCurrents: observation.terminalCurrents,
          diagnostics: observation.diagnostics,
        },
      ] as const;
    }),
  );
  const pnpResultById = new Map<string, TransistorOperatingResult>(
    pnpDcDevices.map((device) => {
      const component = device.instance.component;
      const state =
        pnpIterationStates.get(device.instance.componentId) ??
        device.model.initialIterationState(device.instance);
      const observation = device.model.observe(device.instance, state, {
        baseEmitterDropVolt:
          physicalVoltageAt(component, device.instance.parameters.emitter) -
          physicalVoltageAt(component, device.instance.parameters.base),
        collectorEmitterDropVolt:
          physicalVoltageAt(component, device.instance.parameters.emitter) -
          physicalVoltageAt(component, device.instance.parameters.collector),
      });
      return [
        device.instance.componentId,
        {
          operatingRegion: observation.operatingRegion,
          baseEmitterDrop: observation.baseEmitterDropVolt,
          collectorEmitterDrop: observation.collectorEmitterDropVolt,
          baseCurrent: observation.baseCurrentAmp,
          collectorCurrent: observation.collectorCurrentAmp,
          emitterCurrent: observation.emitterCurrentAmp,
          currentGain: observation.nominalCurrentGain,
          maxCollectorCurrent: observation.maxCollectorCurrentAmp,
          power: observation.powerWatt,
          effectiveCurrentGain: observation.effectiveCurrentGain,
          earlyVoltage: observation.earlyVoltageVolt,
          maxPower: observation.maxPowerWatt,
          currentUtilizationPercent: observation.currentUtilizationPercent,
          powerUtilizationPercent: observation.powerUtilizationPercent,
          stressState: observation.stressState,
          terminalCurrents: observation.terminalCurrents,
          diagnostics: observation.diagnostics,
        },
      ] as const;
    }),
  );
  const transistorResultById = new Map<string, TransistorOperatingResult>(
    transistorModels.map((transistor) => {
      const operatingRegion = transistorRegions.get(transistor.component.id) ?? 'cutoff';
      const gateVoltage = physicalVoltageAt(transistor.component, transistor.gate);
      const drainVoltage = physicalVoltageAt(transistor.component, transistor.drain);
      const sourceVoltage = physicalVoltageAt(transistor.component, transistor.source);
      const gateSourceDrop = gateVoltage - sourceVoltage;
      const drainSourceDrop = drainVoltage - sourceVoltage;
      const overdrive = Math.max(0, gateSourceDrop - transistor.thresholdVoltage);
      const drainCurrent =
        operatingRegion === 'cutoff'
          ? 0
          : operatingRegion === 'active'
            ? transistor.transconductanceFactor * overdrive * overdrive
            : transistor.transconductanceFactor * overdrive * drainSourceDrop;
      return [
        transistor.component.id,
        {
          operatingRegion,
          baseEmitterDrop: gateSourceDrop,
          collectorEmitterDrop: drainSourceDrop,
          baseCurrent: 0,
          collectorCurrent: drainCurrent,
          currentUtilizationPercent: Math.abs(drainCurrent / transistor.maxDrainCurrent) * 100,
          stressState:
            Math.abs(drainCurrent) > transistor.maxDrainCurrent ? 'overcurrent' : 'normal',
          emitterCurrent: drainCurrent,
          currentGain: 0,
          maxCollectorCurrent: transistor.maxDrainCurrent,
        },
      ] as const;
    }),
  );

  const linearDcObservationById = new Map<string, LinearDcObservation>();
  const templateInputs: ArduinoElectricalInput[] | undefined =
    pointSlot && !reusedPoint && failedComponentIds.size === 0 ? [] : undefined;
  const nodes = emitNumericalNodes(
    netlist,
    (node) => voltageFrom(solution as number[], node),
    referenceNodes,
    round,
  );
  type PreparedComponentObservation = ReturnType<
    typeof prepareObservationRouting
  >['components'][number];
  // Generic callbacks may change the borrowed document while stamping or observing.
  const componentObservationEntries =
    observationRouting?.components ??
    document.components.filter((component) => component.kind !== 'wire');
  const components: ComponentResult[] = componentObservationEntries.map(
    (entry: SchematicComponent | PreparedComponentObservation) => {
      const routed = observationRouting ? (entry as PreparedComponentObservation) : undefined;
      const component = routed ? routed.component : (entry as SchematicComponent);
      const terminals = routed ? routed.terminals : terminalsForComponent(component);
      const l298n = l298nObservations.get(component.id);
      const linkedLight = photoresistorLight?.get(component.id);
      const terminalVoltages: Partial<Record<Terminal, number>> = {};
      let terminalIndex = 0;
      for (const terminal of terminals) {
        const node = routed
          ? routed.nodes[terminalIndex++]
          : physicalNodeIndex(component, terminal);
        if (
          l298n &&
          ((l298n.channelA === 'unknown' && (terminal === 'OUT1' || terminal === 'OUT2')) ||
            (l298n.channelB === 'unknown' && (terminal === 'OUT3' || terminal === 'OUT4'))) &&
          !l298nConnectedTerminals?.get(component.id)?.has(terminal)
        )
          continue;
        terminalVoltages[terminal] = node === undefined ? 0 : nodes[node]!.voltage;
      }
      if (failedComponentIds.has(component.id)) {
        const voltages = Object.values(terminalVoltages);
        const voltageDrop = round((voltages[0] ?? 0) - (voltages[1] ?? 0));
        const failedMotorState = isBrushedMotor(component)
          ? options.motorPreviousStateById?.[component.id]
          : undefined;
        const failedMotorProfile = failedMotorState ? brushedMotorProfile(component) : null;
        const failedMotorTransition =
          failedMotorState && failedMotorProfile
            ? options.holdMotorStates
              ? {
                  state: failedMotorState,
                  companion: null,
                  observation: observeBrushedMotorTransientState(
                    failedMotorProfile,
                    failedMotorState,
                    failedMotorState,
                    brushedMotorStepInput(component, voltageDrop, 0),
                  ),
                }
              : advanceBrushedMotorTransientState(
                  failedMotorProfile,
                  failedMotorState,
                  brushedMotorStepInput(
                    component,
                    voltageDrop,
                    options.transientStepSeconds ?? TRANSIENT_INITIAL_SAMPLE_MS / 1_000,
                  ),
                )
            : null;
        return {
          componentId: component.id,
          voltageDrop,
          current: 0,
          terminalVoltages,
          terminalCurrents: Object.fromEntries(
            Object.keys(terminalVoltages).map((terminal) => [terminal, 0]),
          ),
          power: 0,
          brightness: 0,
          lit: false,
          energized: false,
          stressState: 'burned',
          deviceHealth: 'failed_open',
          damageState: 'failed',
          presentationState: 'failed',
          ...(linkedLight ? { illuminanceLux: round(linkedLight.illuminanceLux, 4) } : {}),
          ...(failedMotorTransition
            ? motorComponentObservation(component, failedMotorTransition)
            : {}),
        };
      }
      if (isHcSr04(component) || isPingUltrasonic(component)) {
        const branch = ultrasonicBranchByComponent.get(component.id);
        const signal = isHcSr04(component) ? 'echo' : 'signal';
        const branchCurrent = branch
          ? (physicalVoltageAt(component, branch.terminal) -
              physicalVoltageAt(component, branch.rail)) /
            branch.resistanceOhm
          : 0;
        const terminalCurrents: Partial<Record<Terminal, number>> = Object.fromEntries(
          terminals.map((terminal) => [terminal, 0]),
        );
        if (branch) {
          terminalCurrents[branch.terminal] = roundCurrent(branchCurrent);
          terminalCurrents[branch.rail] = roundCurrent(-branchCurrent);
        }
        return {
          componentId: component.id,
          voltageDrop: round(
            physicalVoltageAt(component, signal) - physicalVoltageAt(component, 'gnd'),
          ),
          current: roundCurrent(Math.abs(branchCurrent)),
          terminalVoltages,
          terminalCurrents,
          power: round(branch ? branchCurrent * branchCurrent * branch.resistanceOhm : 0),
          brightness: 0,
        };
      }
      const branches = observationRouting
        ? (diodeBranchesByComponent!.get(component.id) ?? [])
        : diodeBranches.filter((branch) => branch.component.id === component.id);
      const branchResults = branches.map((branch) => ({ branch, ...resultForBranch(branch) }));
      const componentArduinoBranches = observationRouting
        ? (arduinoBranchesByComponent!.get(component.id) ?? [])
        : arduinoBranches.filter((branch) => branch.component.id === component.id);
      const arduinoBranchResults = componentArduinoBranches.map((branch) => ({
        branch,
        voltageDrop:
          physicalVoltageAt(component, branch.terminal) -
          physicalVoltageAt(component, branch.ground),
        current: currentDeliveredByArduinoBranch(branch),
      }));
      const transistorResult =
        npnResultById.get(component.id) ??
        pnpResultById.get(component.id) ??
        transistorResultById.get(component.id);
      const voltageDrop =
        (l298n
          ? physicalVoltageAt(component, '+12V') - physicalVoltageAt(component, 'GND')
          : undefined) ??
        transistorResult?.collectorEmitterDrop ??
        branchResults[0]?.voltageDrop ??
        arduinoBranchResults.find((entry) => entry.branch.id === 'd13')?.voltageDrop ??
        arduinoBranchResults[0]?.voltageDrop ??
        (component.componentTypeId === 'pir-sensor'
          ? physicalVoltageAt(component, 'signal') - physicalVoltageAt(component, 'gnd')
          : isSimulated(component)
            ? voltageAt(component, 'a') - voltageAt(component, 'b')
            : 0);
      let capacitorObservation = isElectrolyticCapacitor(component)
        ? observeCapacitor(
            capacitorParameters(component),
            options.capacitorPreviousVoltageById?.[component.id] ??
              capacitorParameters(component).initialVoltageVolt,
            voltageDrop,
            options.transientStepSeconds ?? TRANSIENT_INITIAL_SAMPLE_MS / 1_000,
          )
        : undefined;
      if (capacitorObservation && options.holdCapacitorVoltages) {
        capacitorObservation = {
          ...capacitorObservation,
          currentAmp: heldCapacitorCurrents.get(component.id) ?? 0,
        };
      }
      const external =
        options.externalShaft?.winding.componentId === component.id
          ? options.externalShaft
          : undefined;
      let externalCurrent = external?.winding.currentAmp;
      if (external?.prepared) {
        const transition = external.prepared.accept(voltageDrop);
        external.record(voltageDrop, transition);
        externalCurrent = transition.intervalCurrentAmp;
      }
      const motorStep =
        isBrushedMotor(component) && !external
          ? (() => {
              const profile = brushedMotorProfile(component);
              const previousState = options.motorPreviousStateById?.[component.id];
              if (!profile || !previousState) return undefined;
              if (options.holdMotorStates)
                return {
                  state: previousState,
                  companion: null,
                  observation: observeBrushedMotorTransientState(
                    profile,
                    previousState,
                    previousState,
                    brushedMotorStepInput(component, voltageDrop, 0),
                  ),
                };
              return advanceBrushedMotorTransientState(
                profile,
                previousState,
                brushedMotorStepInput(
                  component,
                  voltageDrop,
                  options.transientStepSeconds ?? TRANSIENT_INITIAL_SAMPLE_MS / 1_000,
                ),
              );
            })()
          : undefined;
      const motorCurrent = externalCurrent ?? motorStep?.observation.currentAmp;
      const lampTemperatureCelsius =
        component.kind === 'lamp'
          ? (options.lampTemperatureById?.[component.id] ??
            INCANDESCENT_LAMP_PROFILE.ambientCelsius)
          : undefined;
      const lampResistanceOhm =
        lampTemperatureCelsius === undefined
          ? undefined
          : incandescentLampResistanceOhm(lampTemperatureCelsius);
      const linearDcDevice = linearDcDeviceById.get(component.id);
      templateInputs?.push({
        voltageDrop,
        device: linearDcDevice ?? null,
        branches: branchResults,
      });
      const sensor =
        tmp36Results.get(component.id) ??
        soilResults.get(component.id) ??
        pirResults.get(component.id);
      const reportedLinearCurrent =
        component.kind === 'source' ||
        (linearDcDevice !== undefined && isMultimeterResistanceDevice(linearDcDevice))
          ? -(sourceCurrents.get(component.id) ?? 0)
          : 0;
      let linearDcObservation: LinearDcObservation | undefined =
        linearDcDevice && isRegulatedPowerSupplyDevice(linearDcDevice)
          ? observeRegulatedPowerSupply(
              linearDcDevice.instance,
              regulatedSupplyModes.get(component.id) ?? 'off',
              { voltageDrop, current: reportedLinearCurrent },
            )
          : linearDcDevice?.model.observe?.(linearDcDevice.instance as never, {
              voltageDrop,
              current: reportedLinearCurrent,
            });
      if (
        linearDcDevice !== undefined &&
        isMultimeterResistanceDevice(linearDcDevice) &&
        poweredResistanceMeterIds.has(component.id)
      ) {
        const label = component.name ?? 'Мультиметр';
        linearDcObservation = {
          current: 0,
          power: 0,
          stressState: 'normal',
          measurementMode: 'resistance',
          measuredValue: 0,
          measurementUnit: 'Ω',
          meterTestVoltageVolt: linearDcDevice.instance.parameters.testVoltageVolt,
          meterTestCurrentAmp: 0,
          meterResistanceRangeOhm: linearDcDevice.instance.parameters.maxRangeOhm,
          meterOpenCircuit: false,
          meterExternalPowerPresent: true,
          meterOverload: true,
          terminalCurrents: { 'v-ohm-ma': 0, com: 0 },
          diagnostics: [
            {
              code: 'multimeter_powered_resistance',
              severity: 'error',
              message: `${label}: между щупами обнаружено внешнее напряжение, поэтому измерение сопротивления остановлено.`,
              suggestedAction:
                'Отключите источники питания и разрядите конденсаторы, затем повторите измерение.',
            },
          ],
        };
      }
      if (linearDcObservation) linearDcObservationById.set(component.id, linearDcObservation);
      let current = l298n?.supplyCurrentAmp ?? 0;
      if (sensor) current = sensor.current;
      else if (linearDcObservation) current = linearDcObservation.current;
      else if (isArduinoUno(component))
        current = Math.max(0, ...arduinoBranchResults.map((entry) => Math.abs(entry.current)));
      else if (component.kind === 'photoresistor')
        current =
          voltageDrop / (linkedLight?.resistanceOhm ?? photoresistorResistanceOhm(component));
      else if (component.kind === 'lamp') current = voltageDrop / (lampResistanceOhm as number);
      else if (component.kind === 'piezo') current = voltageDrop / piezoDcResistanceOhm(component);
      else if (motorCurrent !== undefined) current = motorCurrent;
      else if (capacitorObservation) current = capacitorObservation.currentAmp;
      else if (component.kind === 'switch')
        current = switchContactClosed(component) ? voltageDrop / CLOSED_RESISTANCE : 0;
      else if (component.kind === 'button')
        current = component.state === true ? voltageDrop / CLOSED_RESISTANCE : 0;
      else if (component.kind === 'potentiometer') {
        const position = component.wiperPosition ?? 0.5;
        current =
          (voltageAt(component, 'a') - voltageAt(component, 'wiper')) /
          Math.max(CLOSED_RESISTANCE, component.value * position);
      } else if (transistorResult) current = transistorResult.collectorCurrent;
      else if (branches.length > 0)
        current = branchResults.reduce((sum, branch) => sum + branch.current, 0);
      const power =
        sensor?.power ??
        l298n?.powerWatt ??
        linearDcObservation?.power ??
        transistorResult?.power ??
        Math.abs(
          isArduinoUno(component)
            ? arduinoBranchResults.reduce(
                (sum, entry) => sum + Math.abs(entry.current * entry.voltageDrop),
                0,
              )
            : transistorResult
              ? transistorResult.collectorCurrent * transistorResult.collectorEmitterDrop +
                transistorResult.baseCurrent * transistorResult.baseEmitterDrop
              : component.kind === 'lamp'
                ? current * voltageDrop
                : branchResults.length > 0
                  ? branchResults.reduce(
                      (sum, branch) => sum + branch.current * branch.voltageDrop,
                      0,
                    )
                  : current * voltageDrop,
        );
      const branchCurrents = transistorResult
        ? transistorTypeOf(component) === 'fet'
          ? {
              gate: roundCurrent(transistorResult.baseCurrent),
              drain: roundCurrent(transistorResult.collectorCurrent),
              source: roundCurrent(transistorResult.emitterCurrent),
            }
          : {
              base: roundCurrent(transistorResult.baseCurrent),
              collector: roundCurrent(transistorResult.collectorCurrent),
              emitter: roundCurrent(transistorResult.emitterCurrent),
            }
        : isArduinoUno(component)
          ? Object.fromEntries(
              arduinoBranchResults.map(({ branch, current: branchCurrent }) => [
                branch.id,
                roundCurrent(branchCurrent),
              ]),
            )
          : Object.fromEntries(
              branchResults.map(({ branch, current: branchCurrent }) => [
                branch.id,
                roundCurrent(branchCurrent),
              ]),
            );
      const branchBrightness = Object.fromEntries(
        branchResults.map(({ branch, brightness }) => [branch.id, round(brightness, 2)]),
      );
      const brightness =
        component.kind === 'lamp'
          ? incandescentLampBrightnessPercent(lampTemperatureCelsius as number)
          : Math.max(0, ...Object.values(branchBrightness));
      const photoresistorPowerPercent =
        component.kind === 'photoresistor'
          ? (100 * power) / PHOTORESISTOR_PROFILE.maximumPowerWatt
          : undefined;
      const powerUtilizationPercent =
        linearDcObservation?.powerUtilizationPercent ??
        transistorResult?.powerUtilizationPercent ??
        photoresistorPowerPercent;
      const currentUtilizationPercent =
        transistorResult?.currentUtilizationPercent ??
        (branches.length > 0
          ? Math.max(
              0,
              ...branchResults.map(({ branch, current: branchCurrent }) =>
                Math.abs((branchCurrent / branch.nominalCurrentAmp) * 100),
              ),
            )
          : undefined);
      const sourceCurrentUtilizationPercent = linearDcObservation?.currentUtilizationPercent;
      const reverseBreakdown = branchResults.some(
        ({ branch, voltageDrop: branchVoltageDrop }) =>
          branchVoltageDrop < -branch.repetitivePeakReverseVoltage,
      );
      const lampVoltageRatio =
        component.kind === 'lamp'
          ? Math.abs(voltageDrop) / INCANDESCENT_LAMP_PROFILE.ratedVoltageVolt
          : undefined;
      const activePiezoObservation =
        component.kind === 'piezo' ? observeActivePiezo(component, voltageDrop) : null;
      const photoresistorStress =
        photoresistorPowerPercent === undefined
          ? undefined
          : Math.abs(voltageDrop) > PHOTORESISTOR_PROFILE.maximumVoltageVolt
            ? 'burned'
            : photoresistorPowerPercent > 100
              ? 'overcurrent'
              : 'normal';
      const stressState =
        linearDcObservation?.stressState ??
        transistorResult?.stressState ??
        photoresistorStress ??
        (activePiezoObservation?.driveState === 'overvoltage'
          ? 'warning'
          : lampVoltageRatio !== undefined
            ? lampVoltageRatio >= INCANDESCENT_LAMP_PROFILE.overheatVoltageRatio
              ? 'overvoltage'
              : lampVoltageRatio > INCANDESCENT_LAMP_PROFILE.warningVoltageRatio
                ? 'warning'
                : 'normal'
            : nonlinearBranchStress(branchResults, reverseBreakdown));
      const passivePiezoTone =
        component.kind === 'piezo' && piezoOperatingMode(component) === 'passive'
          ? (() => {
              const positiveNode = netlist.nodeOf.get(terminalKey(component.id, 'positive'));
              const negativeNode = netlist.nodeOf.get(terminalKey(component.id, 'negative'));
              if (positiveNode === undefined || negativeNode === undefined) return null;
              for (const arduino of document.components.filter(isArduinoUno)) {
                const groundNodes = ARDUINO_GROUND_TERMINALS.map((terminal) =>
                  netlist.nodeOf.get(terminalKey(arduino.id, terminal)),
                ).filter((node): node is number => node !== undefined);
                const snapshot = arduinoSnapshots.get(arduino.id);
                if (!snapshot) continue;
                for (const tone of arduinoProgrammedToneOutputsFromSnapshot(
                  arduino,
                  snapshot,
                  options.simulationTimeMs ?? 0,
                ).values()) {
                  const toneNode = netlist.nodeOf.get(terminalKey(arduino.id, tone.terminal));
                  if (toneNode === undefined) continue;
                  if (
                    (toneNode === positiveNode && groundNodes.includes(negativeNode)) ||
                    (toneNode === negativeNode && groundNodes.includes(positiveNode))
                  ) {
                    return tone;
                  }
                }
              }
              return null;
            })()
          : null;
      const scopeSettings =
        component.componentTypeId === 'oscilloscope' ? oscilloscopeSettings(component) : null;
      const scopeSignalNode = scopeSettings
        ? netlist.nodeOf.get(terminalKey(component.id, 'signal'))
        : undefined;
      const scopeGroundNode = scopeSettings
        ? netlist.nodeOf.get(terminalKey(component.id, 'ground'))
        : undefined;
      const directGenerator =
        scopeSignalNode === undefined || scopeGroundNode === undefined
          ? null
          : (document.components.find((candidate) => {
              if (candidate.componentTypeId !== 'signal-generator') return false;
              const generatorSignalNode = netlist.nodeOf.get(terminalKey(candidate.id, 'signal'));
              const generatorGroundNode = netlist.nodeOf.get(terminalKey(candidate.id, 'ground'));
              return (
                (generatorSignalNode === scopeSignalNode &&
                  generatorGroundNode === scopeGroundNode) ||
                (generatorSignalNode === scopeGroundNode && generatorGroundNode === scopeSignalNode)
              );
            }) ?? null);
      const directGeneratorSettings = directGenerator
        ? signalGeneratorSettings(directGenerator)
        : null;
      const directGeneratorPolarity = directGenerator
        ? netlist.nodeOf.get(terminalKey(directGenerator.id, 'signal')) === scopeSignalNode
          ? 1
          : -1
        : 1;
      const oscilloscopeTrace =
        !options.suppressOscilloscopeTrace &&
        scopeSettings?.displayEnabled &&
        directGenerator &&
        directGeneratorSettings?.outputEnabled
          ? Array.from({ length: 161 }, (_, index) => {
              const windowMs = scopeSettings.timePerDivisionMs * 10;
              const triggerPhase = signalGeneratorRisingTriggerPhase(
                directGeneratorSettings,
                scopeSettings.triggerLevelVolt,
              );
              const startTimeMs =
                triggerPhase === null
                  ? (options.simulationTimeMs ?? 0) - windowMs
                  : (triggerPhase / directGeneratorSettings.frequencyHz) * 1_000 - windowMs * 0.2;
              const timeMs = startTimeMs + (windowMs * index) / 160;
              return {
                timeMs: round(timeMs, 6),
                voltageVolt: round(
                  directGeneratorPolarity * signalGeneratorVoltageAt(directGenerator, timeMs),
                  9,
                ),
              };
            })
          : undefined;
      return {
        componentId: component.id,
        voltageDrop: round(voltageDrop),
        current: roundCurrent(current),
        terminalVoltages,
        ...(l298n
          ? {
              terminalCurrents: Object.fromEntries(
                Object.entries(l298n.terminalCurrents)
                  .filter(([terminal]) => terminals.includes(terminal))
                  .map(([terminal, value]) => [terminal, roundCurrent(value)]),
              ),
            }
          : motorCurrent !== undefined
            ? {
                terminalCurrents: {
                  positive: roundCurrent(motorCurrent),
                  negative: roundCurrent(-motorCurrent),
                },
              }
            : capacitorObservation
              ? {
                  terminalCurrents: {
                    positive: roundCurrent(capacitorObservation.currentAmp),
                    negative: roundCurrent(-capacitorObservation.currentAmp),
                  },
                }
              : linearDcObservation
                ? {
                    terminalCurrents: Object.fromEntries(
                      Object.entries(linearDcObservation.terminalCurrents).map(
                        ([terminal, value]) => [terminal, roundCurrent(value)],
                      ),
                    ),
                    ...(linearDcObservation.voltageConstraintResidual === undefined
                      ? {}
                      : {
                          voltageConstraintResidual: round(
                            linearDcObservation.voltageConstraintResidual,
                          ),
                        }),
                  }
                : transistorResult?.terminalCurrents
                  ? {
                      terminalCurrents: Object.fromEntries(
                        Object.entries(transistorResult.terminalCurrents).map(
                          ([terminal, value]) => [terminal, roundCurrent(value)],
                        ),
                      ),
                    }
                  : component.kind === 'lamp'
                    ? {
                        terminalCurrents: {
                          L1: roundCurrent(current),
                          L2: roundCurrent(-current),
                        },
                      }
                    : {}),
        power: round(power),
        ...(isServoMotor(component) && options.servoRuntimeStateById?.has(component.id)
          ? {
              servoShaftAngleDegrees: round(
                servoShaftDegrees(
                  options.servoRuntimeStateById.get(component.id)!,
                  Math.round(simulationTimeMs * 1000),
                ),
                6,
              ),
              servoAngleDegrees: round(
                options.servoRuntimeStateById.get(component.id)!.angleDegrees,
                6,
              ),
            }
          : {}),
        ...(sensor
          ? {
              ...('sensorTemperatureCelsius' in sensor
                ? { sensorTemperatureCelsius: sensor.sensorTemperatureCelsius }
                : 'sensorMoisturePercent' in sensor
                  ? {
                      sensorMoisturePercent: sensor.sensorMoisturePercent,
                      sensorResistanceOhm: sensor.sensorResistanceOhm,
                    }
                  : { sensorMotionDetected: sensor.sensorMotionDetected }),
              sensorPowerState: sensor.sensorPowerState,
              sensorOutputRegion: sensor.sensorOutputRegion,
              sensorOutputVoltageVolt: round(sensor.sensorOutputVoltageVolt),
              sensorSupplyVoltageVolt: round(sensor.sensorSupplyVoltageVolt),
              sensorOutputCurrentAmp: roundCurrent(sensor.sensorOutputCurrentAmp),
              terminalCurrents: Object.fromEntries(
                Object.entries(sensor.terminalCurrents).map(([pin, value]) => [
                  pin,
                  roundCurrent(value),
                ]),
              ),
            }
          : {}),
        brightness: round(brightness, 2),
        ...(branches.length > 0 || transistorResult || isArduinoUno(component)
          ? {
              branchCurrents,
              ...(branches.length > 0 ? { branchBrightness } : {}),
            }
          : {}),
        ...(branches.length === 1
          ? {
              continuousCurrentLimitAmp: branches[0]!.nominalCurrentAmp,
              destructiveCurrentLimitAmp: branches[0]!.destructiveCurrentAmp,
              reverseVoltageLimitVolt: branches[0]!.repetitivePeakReverseVoltage,
              ...(component.kind === 'diode' || component.kind === 'led'
                ? {
                    junctionState: reverseBreakdown
                      ? ('reverse_breakdown' as const)
                      : branchResults[0]!.conducting
                        ? ('conducting' as const)
                        : branchResults[0]!.voltageDrop < 0
                          ? ('reverse_blocking' as const)
                          : ('forward_blocking' as const),
                  }
                : {}),
            }
          : {}),
        ...((currentUtilizationPercent ?? sourceCurrentUtilizationPercent) === undefined ||
        stressState === undefined
          ? {}
          : {
              currentUtilizationPercent: round(
                currentUtilizationPercent ?? (sourceCurrentUtilizationPercent as number),
                2,
              ),
            }),
        ...(powerUtilizationPercent === undefined
          ? {}
          : { powerUtilizationPercent: round(powerUtilizationPercent, 2) }),
        ...(linkedLight
          ? {
              illuminanceLux: round(linkedLight.illuminanceLux, 4),
              effectiveResistanceOhm: round(linkedLight.resistanceOhm, 3),
            }
          : {}),
        ...(stressState === undefined
          ? {}
          : {
              stressState,
              ...(reverseBreakdown
                ? {
                    deviceHealth: 'reverse_damaged' as const,
                    damageState: 'destructive_preview' as const,
                    presentationState: 'destructive' as const,
                  }
                : damageObservationForStress(stressState)),
            }),
        ...(linearDcObservation?.internalResistanceOhm !== undefined
          ? {
              internalResistanceOhm: round(linearDcObservation.internalResistanceOhm, 6),
              internalPower: round(linearDcObservation.internalPower ?? 0),
              voltageSag: round(linearDcObservation.voltageSag ?? 0),
              sourceOperatingMode: linearDcObservation.sourceOperatingMode ?? 'idle',
            }
          : {}),
        ...(linearDcObservation?.regulationMode
          ? {
              regulatedOutputEnabled: linearDcObservation.regulatedOutputEnabled ?? false,
              regulationMode: linearDcObservation.regulationMode,
              voltageSetpointVolt: round(linearDcObservation.voltageSetpointVolt ?? 0, 3),
              currentLimitAmp: round(linearDcObservation.currentLimitAmp ?? 0, 3),
              temperatureCelsius: round(linearDcObservation.temperatureCelsius ?? 25, 2),
            }
          : {}),
        ...(linearDcObservation?.measurementMode
          ? {
              measurementMode: linearDcObservation.measurementMode,
              measuredValue: round(linearDcObservation.measuredValue ?? voltageDrop),
              measurementUnit:
                linearDcObservation.measurementUnit ??
                (linearDcObservation.measurementMode === 'dc-current'
                  ? ('A' as const)
                  : linearDcObservation.measurementMode === 'resistance'
                    ? ('Ω' as const)
                    : ('V' as const)),
              ...(linearDcObservation.meterInputResistanceOhm === undefined
                ? {}
                : {
                    meterInputResistanceOhm: round(linearDcObservation.meterInputResistanceOhm, 3),
                  }),
              ...(linearDcObservation.meterShuntResistanceOhm === undefined
                ? {}
                : {
                    meterShuntResistanceOhm: round(linearDcObservation.meterShuntResistanceOhm, 6),
                  }),
              ...(linearDcObservation.meterBurdenVoltageVolt === undefined
                ? {}
                : {
                    meterBurdenVoltageVolt: round(linearDcObservation.meterBurdenVoltageVolt, 9),
                  }),
              ...(linearDcObservation.meterFuseRatingAmp === undefined
                ? {}
                : { meterFuseRatingAmp: round(linearDcObservation.meterFuseRatingAmp, 6) }),
              ...(linearDcObservation.meterFuseState === undefined
                ? {}
                : { meterFuseState: linearDcObservation.meterFuseState }),
              ...(linearDcObservation.meterTestVoltageVolt === undefined
                ? {}
                : { meterTestVoltageVolt: round(linearDcObservation.meterTestVoltageVolt, 6) }),
              ...(linearDcObservation.meterTestCurrentAmp === undefined
                ? {}
                : { meterTestCurrentAmp: roundCurrent(linearDcObservation.meterTestCurrentAmp) }),
              ...(linearDcObservation.meterResistanceRangeOhm === undefined
                ? {}
                : {
                    meterResistanceRangeOhm: round(linearDcObservation.meterResistanceRangeOhm, 3),
                  }),
              ...(linearDcObservation.meterOpenCircuit === undefined
                ? {}
                : { meterOpenCircuit: linearDcObservation.meterOpenCircuit }),
              ...(linearDcObservation.meterExternalPowerPresent === undefined
                ? {}
                : {
                    meterExternalPowerPresent: linearDcObservation.meterExternalPowerPresent,
                  }),
              meterOverload: linearDcObservation.meterOverload ?? false,
            }
          : {}),
        ...(linearDcObservation?.signalWaveform
          ? {
              signalWaveform: linearDcObservation.signalWaveform,
              signalFrequencyHz: round(linearDcObservation.signalFrequencyHz ?? 0, 3),
              signalAmplitudeVpp: round(linearDcObservation.signalAmplitudeVpp ?? 0, 3),
              signalOffsetVolt: round(linearDcObservation.signalOffsetVolt ?? 0, 3),
              signalOutputEnabled: linearDcObservation.signalOutputEnabled ?? false,
              signalInstantaneousVolt: round(linearDcObservation.signalInstantaneousVolt ?? 0, 9),
            }
          : {}),
        ...(scopeSettings
          ? {
              oscilloscopeInputResistanceOhm:
                linearDcObservation?.oscilloscopeInputResistanceOhm ?? 10_000_000,
              oscilloscopeInputVoltageVolt: round(
                linearDcObservation?.oscilloscopeInputVoltageVolt ?? voltageDrop,
                9,
              ),
              oscilloscopeVoltsPerDivision: scopeSettings.voltsPerDivision,
              oscilloscopeTimePerDivisionMs: scopeSettings.timePerDivisionMs,
              oscilloscopeTriggerLevelVolt: scopeSettings.triggerLevelVolt,
              ...(directGeneratorSettings?.outputEnabled
                ? {
                    oscilloscopeFrequencyHz: round(directGeneratorSettings.frequencyHz, 3),
                    oscilloscopeAmplitudeVpp: round(directGeneratorSettings.amplitudeVpp, 3),
                  }
                : {}),
              ...(oscilloscopeTrace ? { oscilloscopeTrace } : {}),
            }
          : {}),
        ...(l298n ? { lit: l298n.ledOn, energized: l298n.motorPowered } : {}),
        ...(component.kind === 'led' ||
        component.kind === 'rgb-led' ||
        component.kind === 'seven-segment'
          ? { lit: brightness > 0 }
          : {}),
        ...(component.kind === 'lamp'
          ? {
              lit: brightness > 0.5,
              energized: Math.abs(current) > 1e-6,
              effectiveResistanceOhm: round(lampResistanceOhm as number, 3),
              ratedVoltageVolt: INCANDESCENT_LAMP_PROFILE.ratedVoltageVolt,
              ratedCurrentAmp: INCANDESCENT_LAMP_PROFILE.ratedCurrentAmp,
              ratedPowerWatt: INCANDESCENT_LAMP_PROFILE.ratedPowerWatt,
              voltageUtilizationPercent: round((lampVoltageRatio as number) * 100, 2),
              filamentState: incandescentLampFilamentState(lampTemperatureCelsius as number),
            }
          : {}),
        ...(component.kind === 'piezo'
          ? {
              energized: activePiezoObservation!.energized || passivePiezoTone !== null,
              frequencyHz: round(
                activePiezoObservation!.energized
                  ? activePiezoObservation!.frequencyHz
                  : (passivePiezoTone?.frequencyHz ?? 0),
                2,
              ),
              soundLevel: round(
                activePiezoObservation!.energized
                  ? activePiezoObservation!.soundLevel
                  : passivePiezoTone === null
                    ? 0
                    : piezoTransducerProfile(component).acousticLevel,
                3,
              ),
              piezoMode: activePiezoObservation!.mode,
              piezoDriveState:
                activePiezoObservation!.mode === 'active'
                  ? activePiezoObservation!.driveState
                  : passivePiezoTone
                    ? ('sounding' as const)
                    : ('silent' as const),
              operatingVoltageMinVolt: activePiezoObservation!.minimumVoltageVolt,
              operatingVoltageMaxVolt: activePiezoObservation!.maximumVoltageVolt,
            }
          : {}),
        ...(isBrushedMotor(component) && !external
          ? motorStep
            ? motorComponentObservation(component, motorStep)
            : {
                energized: false,
                speedPercent: 0,
                direction: 'stopped' as const,
              }
          : {}),
        ...(capacitorObservation
          ? {
              capacitanceFarad: round(capacitorParameters(component).capacitanceFarad, 12),
              chargeCoulomb: round(capacitorObservation.chargeCoulomb, 12),
              storedEnergyJoule: round(capacitorObservation.storedEnergyJoule, 12),
              voltageRatingVolt: round(capacitorParameters(component).voltageRatingVolt, 3),
              stressState: capacitorObservation.overVoltage
                ? ('burned' as const)
                : ('normal' as const),
              deviceHealth: capacitorObservation.overVoltage
                ? ('overheated' as const)
                : ('normal' as const),
              damageState: capacitorObservation.overVoltage
                ? ('destructive_preview' as const)
                : ('none' as const),
              presentationState: capacitorObservation.overVoltage
                ? ('destructive' as const)
                : ('normal' as const),
            }
          : {}),
        ...(isArduinoUno(component) ? { energized: true } : {}),
        ...(transistorResult
          ? {
              operatingRegion: transistorResult.operatingRegion,
              baseCurrent: roundCurrent(transistorResult.baseCurrent),
              collectorCurrent: roundCurrent(transistorResult.collectorCurrent),
              emitterCurrent: roundCurrent(transistorResult.emitterCurrent),
              currentGain: round(transistorResult.currentGain, 2),
              ...(transistorResult.effectiveCurrentGain === undefined
                ? {}
                : { effectiveCurrentGain: round(transistorResult.effectiveCurrentGain, 2) }),
              ...(transistorResult.earlyVoltage === undefined
                ? {}
                : { earlyVoltage: round(transistorResult.earlyVoltage, 2) }),
              maxCollectorCurrent: roundCurrent(transistorResult.maxCollectorCurrent),
              ...(transistorResult.maxPower === undefined
                ? {}
                : { maxPower: round(transistorResult.maxPower) }),
            }
          : {}),
      };
    },
  );
  // Match Array.find: the first result wins even for malformed duplicate IDs.
  const componentResultById = new Map<string, ComponentResult>();
  for (const result of components) {
    if (!componentResultById.has(result.componentId)) {
      componentResultById.set(result.componentId, result);
    }
  }

  for (const [componentId, observation] of [...tmp36Results, ...soilResults, ...pirResults]) {
    diagnostics.push(
      ...observation.diagnostics.map((diagnostic) => ({
        ...diagnostic,
        code: diagnostic.code as DiagnosticCode,
        componentIds: [componentId],
      })),
    );
  }
  for (const [componentId, observation] of linearDcObservationById) {
    diagnostics.push(
      ...observation.diagnostics.map((diagnostic) => ({
        ...diagnostic,
        code: diagnostic.code as DiagnosticCode,
        componentIds: [componentId],
      })),
    );
  }
  for (const [componentId, observation] of npnResultById) {
    diagnostics.push(
      ...(observation.diagnostics ?? []).map((diagnostic) => ({
        ...diagnostic,
        code: diagnostic.code as DiagnosticCode,
        componentIds: [componentId],
      })),
    );
  }
  for (const [componentId, observation] of pnpResultById) {
    diagnostics.push(
      ...(observation.diagnostics ?? []).map((diagnostic) => ({
        ...diagnostic,
        code: diagnostic.code as DiagnosticCode,
        componentIds: [componentId],
      })),
    );
  }

  for (const lamp of document.components.filter((component) => component.kind === 'lamp')) {
    const result = componentResultById.get(lamp.id);
    if (!result || failedComponentIds.has(lamp.id)) continue;
    const voltageRatio = Math.abs(result.voltageDrop) / INCANDESCENT_LAMP_PROFILE.ratedVoltageVolt;
    if (voltageRatio <= INCANDESCENT_LAMP_PROFILE.warningVoltageRatio) continue;
    const destructive = voltageRatio >= INCANDESCENT_LAMP_PROFILE.overheatVoltageRatio;
    diagnostics.push({
      code: 'lamp_overvoltage',
      severity: destructive ? 'error' : 'warning',
      message: `${lamp.name ?? 'Лампа накаливания'}: напряжение ${Math.abs(result.voltageDrop).toFixed(2)} В выше номинальных ${INCANDESCENT_LAMP_PROFILE.ratedVoltageVolt.toFixed(0)} В. Нить перегревается.`,
      componentIds: [lamp.id],
      suggestedAction: destructive
        ? 'Уменьшите напряжение: при длительной перегрузке нить перегорит и разомкнёт цепь.'
        : 'Для штатной работы уменьшите напряжение до 6 В или ниже.',
    });
  }

  for (const piezo of document.components.filter((component) => component.kind === 'piezo')) {
    const result = componentResultById.get(piezo.id);
    if (!result || result.piezoMode !== 'active') continue;
    if (result.piezoDriveState === 'reverse_polarity') {
      diagnostics.push({
        code: 'piezo_reverse_polarity',
        severity: 'warning',
        message: `${piezo.name ?? 'Активный пьезоэлемент'}: полярность питания перепутана, поэтому звук выключен.`,
        componentIds: [piezo.id],
        suggestedAction: 'Подключите положительный вывод к плюсу, отрицательный — к минусу.',
      });
    }
    if (result.piezoDriveState === 'overvoltage') {
      diagnostics.push({
        code: 'piezo_overvoltage',
        severity: 'warning',
        message: `${piezo.name ?? 'Активный пьезоэлемент'}: напряжение ${Math.abs(result.voltageDrop).toFixed(2)} В выше допустимых ${(result.operatingVoltageMaxVolt ?? 12).toFixed(0)} В.`,
        componentIds: [piezo.id],
        suggestedAction: 'Уменьшите напряжение питания до 12 В или ниже.',
      });
    }
  }

  for (const motor of document.components.filter(isBrushedMotor)) {
    const result = componentResultById.get(motor.id);
    if (!result) continue;
    if (result.motorVoltageState === 'overvoltage') {
      const maximumVoltage = result.operatingVoltageMaxVolt ?? 0;
      const minimumVoltage = result.operatingVoltageMinVolt ?? 0;
      const destructive =
        result.presentationState === 'destructive' || result.presentationState === 'failed';
      diagnostics.push({
        code: 'motor_overvoltage',
        severity: destructive ? 'error' : 'warning',
        message: `${motor.name ?? motor.id}: напряжение ${Math.abs(result.voltageDrop).toFixed(2)} В выше рабочего диапазона до ${motor.componentTypeId === 'vibration-motor' ? maximumVoltage.toFixed(1) : maximumVoltage.toFixed(0)} В.`,
        componentIds: [motor.id],
        suggestedAction:
          motor.componentTypeId === 'gearmotor'
            ? `Этот TT-мотор рассчитан на 3–${maximumVoltage.toFixed(0)} В. При длительном питании ${Math.abs(result.voltageDrop).toFixed(1)} В накапливается повреждение и обмотка перегорит; для штатной работы уменьшите напряжение.`
            : motor.componentTypeId === 'vibration-motor'
              ? `Этот монетный вибромотор рассчитан на ${minimumVoltage.toFixed(1)}–${maximumVoltage.toFixed(1)} В. Уменьшите напряжение: длительная работа выше диапазона повреждает щётки и обмотку.`
              : 'Уменьшите напряжение. Для контролируемого опыта с нагревом используйте блокировку вала.',
      });
    }
    if (result.motorOperatingMode === 'stalled') {
      const overloaded =
        motor.stateProperties?.['shaftLocked'] !== true &&
        (result.outputLoadTorqueNewtonMeter ?? 0) > 0;
      const cause = overloaded ? 'нагрузка удерживает вал' : 'вал заблокирован';
      diagnostics.push({
        code: 'motor_stalled',
        severity: 'warning',
        message: `${motor.name ?? motor.id}: ${cause}, ток ${(Math.abs(result.current) * 1_000).toFixed(0)} мА нагревает обмотку.`,
        componentIds: [motor.id],
        suggestedAction: overloaded
          ? 'Уменьшите нагрузку на вал и проверьте обороты.'
          : 'Освободите вал или наблюдайте рассчитанный нагрев в техническом состоянии.',
      });
    }
  }

  for (const capacitor of capacitors) {
    const result = componentResultById.get(capacitor.id);
    if (!result) continue;
    const parameters = capacitorParameters(capacitor);
    if (result.voltageDrop < -0.1) {
      diagnostics.push({
        code: 'capacitor_reverse_polarity',
        severity: 'info',
        message: `${capacitor.name ?? capacitor.id}: напряжение на выводах сейчас имеет обратный знак относительно маркировки +/−.`,
        componentIds: [capacitor.id],
        suggestedAction:
          'В переменной схеме это часть рассчитанного цикла; при постоянном обратном напряжении проверьте подключение или используйте неполярный конденсатор.',
      });
    }
    if (Math.abs(result.voltageDrop) > parameters.voltageRatingVolt) {
      diagnostics.push({
        code: 'capacitor_overvoltage',
        severity: 'error',
        message: `${capacitor.name ?? capacitor.id}: напряжение ${Math.abs(result.voltageDrop).toFixed(2)} В превышает допустимые ${parameters.voltageRatingVolt.toFixed(0)} В.`,
        componentIds: [capacitor.id],
        suggestedAction:
          'Уменьшите напряжение или выберите конденсатор с большим рабочим напряжением.',
      });
    }
  }

  for (const component of observationRouting?.nonlinearComponents ??
    document.components.filter((item) => nonlinearDcBranchesForComponent(item).length > 0)) {
    const componentBranches = observationRouting
      ? (diodeBranchesByComponent!.get(component.id) ?? [])
      : diodeBranches.filter((branch) => branch.component.id === component.id);
    const result = componentResultById.get(component.id);
    const reverseBranches = componentBranches.filter((branch) => {
      const anodeVoltage = result?.terminalVoltages[branch.anode] ?? 0;
      const cathodeVoltage = result?.terminalVoltages[branch.cathode] ?? 0;
      // An off segment driven LOW sits slightly below a shared cathode
      // switched by a saturated NPN. That small offset is not a wiring error.
      const threshold = component.kind === 'seven-segment' ? 0.5 : 0.05;
      if (component.kind === 'seven-segment' && cathodeVoltage - anodeVoltage > threshold) {
        // An isolated segment or a common pin connected only to an off
        // collector has no reverse-bias supply. GMIN sets a numerical voltage
        // there even while the adjacent digit is being scanned normally.
        const open = (pin: Terminal) => {
          const node = physicalNodeIndex(component, pin);
          const keys = netlist.terminalsByNode.get(node);
          return keys?.every(
            (key) =>
              key === terminalKey(component.id, pin) ||
              isConductorKey(document, key) ||
              (['top-3', 'bottom-3'].includes(pin) &&
                (key === terminalKey(component.id, 'top-3') ||
                  key === terminalKey(component.id, 'bottom-3') ||
                  [...npnDcDevices, ...pnpDcDevices].some(
                    ({ instance }) =>
                      key === terminalKey(instance.componentId, 'collector') &&
                      componentResultById.get(instance.componentId)?.operatingRegion === 'cutoff',
                  ))),
          );
        };
        if (open(branch.anode) || open(branch.cathode)) return false;
      }
      return anodeVoltage - cathodeVoltage < -threshold;
    });
    if (reverseBranches.length > 0 && component.kind !== 'diode' && component.kind !== 'led') {
      diagnostics.push({
        code: 'reverse_polarity',
        severity: 'warning',
        message: `${component.name ?? component.id}: обратная полярность ${reverseBranches.map((branch) => branch.id).join(', ')}.`,
        componentIds: [component.id],
        suggestedAction: 'Проверьте анод, катод и общий вывод.',
      });
    }
    if (component.kind === 'diode') {
      const reverseBreakdown = componentBranches.filter((branch) => {
        const anodeVoltage = result?.terminalVoltages[branch.anode] ?? 0;
        const cathodeVoltage = result?.terminalVoltages[branch.cathode] ?? 0;
        return cathodeVoltage - anodeVoltage > branch.repetitivePeakReverseVoltage;
      });
      if (reverseBreakdown.length > 0) {
        const branch = reverseBreakdown[0]!;
        diagnostics.push({
          code: 'diode_reverse_breakdown',
          severity: 'error',
          message: `${component.name ?? component.id}: обратное напряжение превысило ${branch.repetitivePeakReverseVoltage.toFixed(0)} В. Диод находится в разрушительном режиме.`,
          componentIds: [component.id],
          suggestedAction: 'Уменьшите обратное напряжение или выберите диод с большим VRRM.',
        });
      }
    }
    const nearLimit = componentBranches.filter((branch) => {
      const current = Math.abs(result?.branchCurrents?.[branch.id] ?? 0);
      return (
        branch.nearLimitWarning &&
        current >= branch.nominalCurrentAmp * LED_WARNING_RATIO &&
        current <= branch.nominalCurrentAmp
      );
    });
    if (nearLimit.length > 0) {
      diagnostics.push({
        code: component.kind === 'diode' ? 'diode_near_limit' : 'led_near_limit',
        severity: 'warning',
        message:
          component.kind === 'diode'
            ? `${component.name ?? component.id}: ток близок к длительному пределу ${nearLimit[0]!.nominalCurrentAmp.toFixed(3)} А.`
            : `${component.name ?? component.id}: ток близок к номинальному пределу в ${nearLimit.map((branch) => branch.id).join(', ')}. Светодиод пока работает, но запас по току мал.`,
        componentIds: [component.id],
        suggestedAction:
          component.kind === 'diode'
            ? 'Уменьшите ток или выберите диод с большим допустимым током.'
            : 'Увеличьте сопротивление, чтобы оставить безопасный запас по току.',
      });
    }
    const overloaded = componentBranches.filter(
      (branch) => Math.abs(result?.branchCurrents?.[branch.id] ?? 0) > branch.nominalCurrentAmp,
    );
    if (overloaded.length > 0) {
      const current = Math.abs(result?.branchCurrents?.[overloaded[0]!.id] ?? 0);
      diagnostics.push({
        code: component.kind === 'diode' ? 'diode_overcurrent' : 'led_overcurrent',
        severity: component.kind === 'diode' ? 'error' : 'warning',
        message:
          component.kind === 'diode'
            ? `${component.name ?? component.id}: ток ${formatReferenceMilliamp(current)} превышает длительный предел ${(overloaded[0]!.nominalCurrentAmp * 1000).toFixed(0)} mA.`
            : component.kind === 'led'
              ? `Сила тока в светодиоде равна ${formatReferenceMilliamp(current)} (максимальное рекомендуемое значение — 20.0 mA). Это может привести к сокращению срока службы светодиода.`
              : `${component.name ?? component.id}: ток выше номинальных ${(overloaded[0]!.nominalCurrentAmp * 1000).toFixed(0)} мА в ${overloaded.map((branch) => branch.id).join(', ')}. Возможна деградация светодиода.`,
        componentIds: [component.id],
        ...(component.kind === 'led'
          ? {}
          : { suggestedAction: 'Увеличьте токоограничивающее сопротивление.' }),
      });
    }
    const burnedOut = componentBranches.filter(
      (branch) => Math.abs(result?.branchCurrents?.[branch.id] ?? 0) > branch.destructiveCurrentAmp,
    );
    if (burnedOut.length > 0 && component.kind !== 'diode') {
      const current = Math.abs(result?.branchCurrents?.[burnedOut[0]!.id] ?? 0);
      diagnostics.push({
        code: 'led_burnout',
        severity: 'error',
        message:
          component.kind === 'led'
            ? `Сила тока в светодиоде равна ${formatReferenceMilliamp(current)} (разрушительный предел — ${(burnedOut[0]!.destructiveCurrentAmp * 1000).toFixed(0)} mA).`
            : `${component.name ?? component.id}: ток превысил разрушительный предел ${(burnedOut[0]!.destructiveCurrentAmp * 1000).toFixed(0)} мА в ${burnedOut.map((branch) => branch.id).join(', ')}. Светодиод перегорел в этой рабочей точке.`,
        componentIds: [component.id],
        ...(component.kind === 'led'
          ? {}
          : {
              suggestedAction:
                'Остановите моделирование, уменьшите напряжение или добавьте сопротивление.',
            }),
      });
    }
  }

  for (const transistor of transistorModels) {
    const result = transistorResultById.get(transistor.component.id);
    if (!result) continue;
    if (Math.abs(result.baseEmitterDrop) > 20) {
      diagnostics.push({
        code: 'transistor_reverse_bias',
        severity: 'error',
        message: `${transistor.component.name ?? transistor.component.id}: напряжение затвор–исток ${result.baseEmitterDrop.toFixed(1)} В превышает пробивное для затвора.`,
        componentIds: [transistor.component.id],
        suggestedAction: 'Проверьте распиновку S, G, D и полярность питания.',
      });
    }
    const magnitude = Math.abs(result.collectorCurrent);
    if (magnitude > result.maxCollectorCurrent) {
      diagnostics.push({
        code: 'transistor_overcurrent',
        severity: 'error',
        message: `${transistor.component.name ?? transistor.component.id}: ток стока ${(magnitude * 1000).toFixed(1)} мА превышает допустимые ${(result.maxCollectorCurrent * 1000).toFixed(1)} мА.`,
        componentIds: [transistor.component.id],
        suggestedAction: 'Увеличьте сопротивление нагрузки или уменьшите напряжение затвора.',
      });
    }
  }

  const totalSourceCurrent = Math.max(
    0,
    ...sources.map((source) => Math.abs(sourceCurrents.get(source.id) ?? 0)),
    ...arduinoBranches.map((branch) => Math.abs(currentDeliveredByArduinoBranch(branch))),
  );
  const drivenOutputs = [
    ...arduinoBranches
      .filter((branch) => {
        const snapshot = arduinoSnapshots.get(branch.component.id);
        return (
          snapshot?.pinModes.get(branch.terminal) === 'OUTPUT' ||
          snapshot?.tones.has(branch.terminal) ||
          branch.id.startsWith('servo-')
        );
      })
      .map((branch) => ({ ...branch, high: branch.targetVoltage > 0 })),
    ...ultrasonicBranches.map((branch) => ({
      ...branch,
      ground: 'gnd' as const,
      high: branch.rail === 'vcc',
    })),
  ];
  const diagnosedOutputConflicts = new Set<string>();
  for (const branch of ultrasonicBranches) {
    const signalNode = physicalNodeIndex(branch.component, branch.terminal);
    const groundNode = physicalNodeIndex(branch.component, 'gnd');
    if (signalNode === undefined || groundNode === undefined) continue;
    const netIds = [`net-${signalNode}`];
    if (branch.rail === 'vcc' && signalNode === groundNode) {
      diagnostics.push({
        code: 'short_circuit',
        severity: 'error',
        message: `${branch.component.name ?? branch.component.id}: активный HIGH-выход замкнут на GND.`,
        componentIds: [branch.component.id],
        netIds,
        suggestedAction: 'Уберите прямое соединение сигнального выхода с GND.',
      });
    }
    const opposing = drivenOutputs.filter(
      (driver) =>
        driver.component.id !== branch.component.id &&
        driver.high !== (branch.rail === 'vcc') &&
        physicalNodeIndex(driver.component, driver.terminal) === signalNode &&
        physicalNodeIndex(driver.component, driver.ground) === groundNode,
    );
    if (opposing.length === 0) continue;
    const componentIds = [
      ...new Set([branch.component.id, ...opposing.map((driver) => driver.component.id)]),
    ].sort();
    const key = JSON.stringify([signalNode, componentIds]);
    if (diagnosedOutputConflicts.has(key)) continue;
    diagnosedOutputConflicts.add(key);
    diagnostics.push({
      code: 'conflicting_sources',
      severity: 'error',
      message:
        'Ультразвуковой выход и другой активный выход задают противоположные уровни одной сети.',
      componentIds,
      netIds,
      suggestedAction: 'Переведите принимающий GPIO в INPUT и проверьте сигнальные соединения.',
    });
  }
  const sourcesByIsland = new Map<number, SchematicComponent[]>();
  for (const source of sources) {
    const positiveNode = netlist.nodeOf.get(terminalKey(source.id, logicalTerminal(source, 'a')));
    if (positiveNode === undefined) continue;
    const island = findIsland(positiveNode);
    sourcesByIsland.set(island, [...(sourcesByIsland.get(island) ?? []), source]);
  }
  for (const islandSources of sourcesByIsland.values()) {
    const activeSources = islandSources.filter(
      (source) => Math.abs(sourceCurrents.get(source.id) ?? 0) >= CURRENT_DEADBAND_AMP,
    );
    const absorbingSources = activeSources.filter(
      (source) => (sourceCurrents.get(source.id) ?? 0) < -CURRENT_DEADBAND_AMP,
    );
    const deliveringSources = activeSources.filter(
      (source) => (sourceCurrents.get(source.id) ?? 0) > CURRENT_DEADBAND_AMP,
    );
    if (absorbingSources.length === 0 || deliveringSources.length === 0) continue;
    const affectedSources = [...activeSources].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    );
    const reverseCurrentMilliamp = Math.max(
      ...absorbingSources.map((source) => Math.abs(sourceCurrents.get(source.id) ?? 0) * 1000),
    );
    const destructive = affectedSources.some((source) => {
      const stress = linearDcObservationById.get(source.id)?.stressState;
      return stress === 'overcurrent' || stress === 'burned';
    });
    diagnostics.push({
      code: 'conflicting_sources',
      severity: destructive ? 'error' : 'warning',
      message: `Источники включены несогласованно: обратный ток ${reverseCurrentMilliamp.toFixed(1)} мА.`,
      componentIds: affectedSources.map((source) => source.id),
      suggestedAction: 'Проверьте напряжения и полярность соединённых источников.',
    });
  }
  for (const source of sources) {
    const deliveredCurrent = Math.abs(sourceCurrents.get(source.id) ?? 0);
    if (
      directlyShortedSourceIds.has(source.id) &&
      source.componentTypeId !== 'regulated-power-supply'
    ) {
      diagnostics.push({
        code: 'short_circuit',
        severity: 'error',
        message: `${source.name ?? source.id}: КЗ, ${formatReferenceMilliamp(deliveredCurrent)}.`,
        componentIds: [source.id],
        suggestedAction: 'Уберите прямое соединение между клеммами источника.',
      });
    }
  }
  const highCurrentSourceIds = sources
    .filter(
      (source) =>
        !directlyShortedSourceIds.has(source.id) &&
        source.componentTypeId !== 'regulated-power-supply' &&
        Math.abs(sourceCurrents.get(source.id) ?? 0) > SHORT_CIRCUIT_CURRENT_A,
    )
    .map((source) => source.id);
  const highCurrentArduinoIds = document.components
    .filter(
      (component) =>
        isArduinoUno(component) &&
        arduinoBranches.some(
          (branch) =>
            branch.component.id === component.id &&
            Math.abs(currentDeliveredByArduinoBranch(branch)) > SHORT_CIRCUIT_CURRENT_A,
        ),
    )
    .map((component) => component.id);
  const highCurrentProviderIds = [...new Set([...highCurrentSourceIds, ...highCurrentArduinoIds])];
  if (highCurrentProviderIds.length > 0) {
    diagnostics.push({
      code: 'short_circuit',
      severity: 'error',
      message: `Ток источника ${totalSourceCurrent.toFixed(2)} А указывает на короткое замыкание.`,
      componentIds: highCurrentProviderIds,
      suggestedAction: 'Остановите моделирование и добавьте сопротивление в путь тока.',
    });
  }

  // Zero current is a legitimate operating point: an open switch or a
  // reverse-biased diode is often exactly what the circuit is meant to do.
  // It therefore falls through to the neutral circuit_ok observation instead
  // of creating a warning or attaching a fault marker to the source.
  if (!diagnostics.some((diagnostic) => diagnostic.severity !== 'info')) {
    diagnostics.push(circuitOkDiagnostic(totalSourceCurrent));
  }

  if (
    pointSlot &&
    !reusedPoint &&
    finalMatrix &&
    finalRhs &&
    diagnostics.every(
      (diagnostic) =>
        diagnostic.code === 'circuit_ok' ||
        (diagnostic.code === 'led_near_limit' &&
          diagnostic.severity === 'warning' &&
          rawDisplayElectricalDefinitionIsOriginal() &&
          !diagnostic.wireIds?.length &&
          !diagnostic.netIds?.length &&
          !!diagnostic.componentIds?.length &&
          diagnostic.componentIds.every((id) =>
            document.components.some(
              (component) =>
                component.id === id &&
                component.kind === 'seven-segment' &&
                component.componentTypeId === 'seven-segment-display',
            ),
          ) &&
          (!diagnostic.anchors ||
            diagnostic.anchors.every(
              (anchor) =>
                anchor.kind === 'component' && diagnostic.componentIds!.includes(anchor.id),
            ))),
    )
  ) {
    pointSlot.point = {
      solution,
      matrix: finalMatrix,
      rhs: finalRhs,
      diodeStates: new Map(diodeStates),
      diodeSegments: new Map(diodeSegmentIndices),
      iterations,
      ...(templateInputs &&
      components.every((component) =>
        Object.values(component).every((value) =>
          typeof value === 'number'
            ? Number.isFinite(value)
            : value && typeof value === 'object'
              ? Object.values(value).every(
                  (entry) => typeof entry !== 'number' || Number.isFinite(entry),
                )
              : true,
        ),
      ) &&
      nodes.every((node) => Number.isFinite(node.voltage))
        ? {
            template: Object.freeze({
              components: Object.freeze(
                components.map((component, index) =>
                  retainArduinoElectricalComponent(
                    component,
                    templateInputs[index]!,
                    options.operatingPointReuse,
                  ),
                ),
              ),
              nodes: Object.freeze(
                nodes.map((node) =>
                  Object.freeze(copyNumericalNode(node, Object.freeze([...node.terminals]))),
                ),
              ),
              sourceCurrents: Object.freeze(arduinoBranches.map(currentDeliveredByArduinoBranch)),
              ...(diagnostics.some((diagnostic) => diagnostic.code === 'led_near_limit')
                ? {
                    rawSevenSegmentDiagnostics: structuredClone(
                      diagnostics.map(withDiagnosticAnchors),
                    ),
                  }
                : {}),
            }),
          }
        : {}),
    };
  }
  return {
    solved: true,
    status: 'solved',
    current: roundCurrent(totalSourceCurrent),
    components,
    nodes,
    diagnostics: diagnostics.map(withDiagnosticAnchors),
    iterations,
    numericalResidual,
    numericalTolerance,
    ...(controllerState ? { controllerState } : {}),
  };
}

/** A synchronous, request-local observation for the clock and its independent quality check. */
export interface ArduinoElectricalCheckpoint {
  readonly components: readonly ComponentResult[];
  readonly nodes: readonly NodeResult[];
  readonly current: number;
  readonly iterations: number;
  readonly numericalResidual: number;
  readonly numericalTolerance: number;
  readonly transientState: CapacitorTransientState;
  readonly transientAnalysis: NonNullable<SolveResult['transientAnalysis']>;
  readonly controllerState: ArduinoControllerState;
}

const checkpointHandleBrand = Symbol('private electrical checkpoint');
export interface ArduinoElectricalCheckpointHandle {
  readonly [checkpointHandleBrand]: true;
}
const checkpointFrames = new WeakMap<
  ArduinoElectricalCheckpointHandle,
  {
    readonly owner: object;
    readonly document: ElectronicsDocument;
    readonly compiled: object;
    readonly frame: ArduinoElectricalCheckpoint;
  }
>();
const checkpointBindings = new WeakMap<
  object,
  { readonly document: ElectronicsDocument; readonly compiled: object }
>();
/** Read only the private slot after matching all identities. Never inspect properties of a caller's handle. */
export function takeArduinoElectricalCheckpoint(
  handle: ArduinoElectricalCheckpointHandle,
  owner: object,
  document: ElectronicsDocument,
  compiled: object,
): ArduinoElectricalCheckpoint | undefined {
  const entry = checkpointFrames.get(handle);
  if (
    !entry ||
    entry.owner !== owner ||
    entry.document !== document ||
    entry.compiled !== compiled ||
    !arduinoQualityLayouts.has(owner)
  )
    return undefined;
  checkpointFrames.delete(handle);
  return entry.frame;
}

interface ArduinoElectricalColumns {
  readonly components: readonly ComponentResult[];
  readonly thermal: readonly ArduinoThermalColumn[];
}

function compileArduinoElectricalColumns(
  template: ArduinoElectricalTemplate,
  preparation: NonNullable<ReturnType<CircuitSolvePreparation>>,
): ArduinoElectricalColumns | undefined {
  if (!resistorDeviceModelHasOriginalDefinition()) return undefined;
  const components = Object.freeze(
    template.components.map(({ fields, indicators }) =>
      Object.freeze({ ...fields, ...indicators }),
    ),
  );
  const thermal = compileThermalColumns(components, preparation);
  return thermal && { components, thermal };
}

// Only this canonical pure observer may run speculatively. A changed model, accessor, or
// new device takes the existing solve before calling its observer.
const originalCheckpointResistorObservation = RESISTOR_DEVICE_MODEL.observe;
function checkpointHasOrdinaryStress(template: ArduinoElectricalTemplate): boolean {
  for (const { input } of template.components) {
    const { device, branches, voltageDrop } = input;
    if (
      device &&
      (!isResistorDevice(device) ||
        device.model !== RESISTOR_DEVICE_MODEL ||
        !originalCheckpointResistorObservation ||
        Object.getOwnPropertyDescriptor(device.model, 'observe')?.value !==
          originalCheckpointResistorObservation)
    )
      return false;
    const observation =
      device &&
      originalCheckpointResistorObservation?.(device.instance, { voltageDrop, current: 0 });
    if (observation?.diagnostics.length) return false;
    const reverseBreakdown = branches.some(
      (entry) => entry.voltageDrop < -entry.branch.repetitivePeakReverseVoltage,
    );
    const stress = observation?.stressState ?? nonlinearBranchStress(branches, reverseBreakdown);
    if (reverseBreakdown || (stress !== undefined && stress !== 'normal')) return false;
  }
  return true;
}

/** The generic solver owns topology changes, rejected steps and all public frames. */
export function createArduinoElectricalCheckpointSolver(
  document: ElectronicsDocument,
  reuse: ArduinoOperatingPointReuse,
) {
  const columnsByTemplate = new WeakMap<ArduinoElectricalTemplate, ArduinoElectricalColumns>();
  return (
    preparation: CircuitSolvePreparation,
    held: ReadonlyMap<string, ArduinoRuntimeSnapshot>,
    timeMs: number,
    previous: CapacitorTransientState,
    epochs: ReadonlyMap<string, ArduinoThermalEpoch>,
  ): ArduinoElectricalCheckpointHandle | undefined => {
    const owner = arduinoQualityOwners.get(reuse);
    const binding = owner && checkpointBindings.get(owner);
    if (!owner || !binding || binding.document !== document) return undefined;
    const prepared = preparation(document);
    if (
      !prepared ||
      !Number.isFinite(timeMs) ||
      !capacitorTransientStateIsCompatible(previous, [], [], [], timeMs, true)
    )
      return undefined;
    const stepMs = timeMs - previous.simulationTimeMs;
    if (
      stepMs < 0 ||
      stepMs > TRANSIENT_TARGET_STEP_MS ||
      previous.capacitors.length ||
      previous.bjtRegions?.length ||
      previous.motors?.length ||
      previous.multimeterFuses?.length ||
      previous.thermal.some((entry) => entry.failureMode !== 'none') ||
      previous.thermal.length !== prepared.orderedThermalComponents.length
    )
      return undefined;
    const branches = document.components.flatMap((component) => {
      const snapshot = held.get(component.id);
      return snapshot
        ? arduinoOutputBranchesFromSnapshot(component, snapshot, timeMs).map((branch) => ({
            component,
            ...branch,
          }))
        : [];
    });
    const point = reuse(document, branches, held, new Set())?.point;
    const template = point?.template;
    if (!point || !template || template.rawSevenSegmentDiagnostics || point.iterations <= 0)
      return undefined;
    const numerical = electricalNumericalQuality(point.solution, point.matrix, point.rhs);
    if (
      !Number.isFinite(numerical.numericalResidual) ||
      !Number.isFinite(numerical.numericalTolerance) ||
      numerical.numericalResidual > numerical.numericalTolerance ||
      template.sourceCurrents.some(
        (i) => !Number.isFinite(i) || Math.abs(i) > SHORT_CIRCUIT_CURRENT_A,
      )
    )
      return undefined;
    let columns = columnsByTemplate.get(template);
    if (!columns) {
      columns = compileArduinoElectricalColumns(template, prepared);
      if (!columns) return undefined;
      columnsByTemplate.set(template, columns);
    }
    if (!checkpointHasOrdinaryStress(template)) return undefined;
    const thermal: ThermalTransientStateEntry[] = [];
    for (const [index, column] of columns.thermal.entries()) {
      const prior = previous.thermal[index];
      if (
        !prior ||
        prior.componentId !== column.componentId ||
        prior.profileKey !== column.profileKey ||
        prior.failureMode !== 'none' ||
        prior.temperatureCelsius >= column.profile.warningTemperatureCelsius ||
        prior.accumulatedDamage >= 0.35
      )
        return undefined;
      if (stepMs === 0) {
        thermal.push(prior);
        continue;
      }
      const epoch = epochs.get(column.componentId);
      const observation = column.advance(
        epoch?.temperatureCelsius ?? prior.temperatureCelsius,
        epoch?.accumulatedDamage ?? prior.accumulatedDamage,
        epoch ? (Math.round(timeMs * 1000) - epoch.atMicroseconds) / 1_000_000 : stepMs / 1000,
      );
      if (observation.state !== 'normal' || observation.failed) return undefined;
      thermal.push(nextThermalEntry(prior, observation));
    }
    const controllerState = controllerObservation(held, timeMs);
    if (!controllerState) return undefined;
    const result: ArduinoElectricalCheckpoint = {
      components: columns.components,
      nodes: template.nodes,
      current: roundCurrent(Math.max(0, ...template.sourceCurrents.map(Math.abs))),
      iterations: point.iterations,
      ...numerical,
      controllerState,
      transientAnalysis: {
        acceptedSteps: stepMs ? 1 : 0,
        rejectedSteps: 0,
        minStepMs: stepMs,
        maxStepMs: stepMs,
      },
      transientState: {
        version: 2,
        simulationTimeMs: timeMs,
        capacitors: [],
        thermal,
        bjtRegions: [],
        motors: [],
        multimeterFuses: [],
      },
    };
    const handle = Object.freeze({ [checkpointHandleBrand]: true as const });
    checkpointFrames.set(handle, { owner, document, compiled: binding.compiled, frame: result });
    return handle;
  };
}
