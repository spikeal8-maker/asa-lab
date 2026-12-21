import type { SchematicComponent, Terminal } from '../document.js';
import { batteryCase } from './thermal-transient-model.js';
import {
  componentModelIdentityIsInstalled,
  electricalModelIdentityForComponent,
} from '../model-identity.js';
import type { DeviceDiagnostic, DeviceModel, NormalizedDevice } from './device-model.js';
import { captureDeviceModelDefinition, captureDeviceModelOwnDataProperty } from './device-model.js';
import {
  regulatedPowerSupplyModeForOperatingPoint,
  regulatedPowerSupplySettings,
  regulatedPowerSupplyStamp,
  regulatedPowerSupplyTemperatureCelsius,
  regulatedPowerSupplyValidationMessage,
  type RegulatedPowerSupplyMode,
  type RegulatedPowerSupplySettings,
} from './regulated-power-supply-model.js';
import {
  OSCILLOSCOPE_INPUT_RESISTANCE_OHM,
  SIGNAL_GENERATOR_DISABLED_OUTPUT_RESISTANCE_OHM,
  signalGeneratorSettings,
  signalGeneratorValidationMessage,
  type SignalGeneratorSettings,
} from './signal-generator-model.js';

const CLOSED_RESISTANCE_OHM = 1e-4;
const LEGACY_SOURCE_RESISTANCE_OHM = 1e-12;
const FRESH_AA_INTERNAL_RESISTANCE_OHM = 0.225;
const FRESH_CR2032_INTERNAL_RESISTANCE_OHM = 13;
const DEFAULT_RESISTOR_POWER_RATING_W = 0.25;
const RESISTOR_WARNING_PERCENT = 80;
export const MULTIMETER_DC_INPUT_RESISTANCE_OHM = 10_000_000;
export const MULTIMETER_DC_MAX_INPUT_VOLTAGE = 1_000;
/** Fluke 87V 400 mA range: typical burden 1.8 mV/mA, modelled as 1.8 ohm. */
export const MULTIMETER_DC_CURRENT_SHUNT_RESISTANCE_OHM = 1.8;
export const MULTIMETER_DC_CURRENT_RANGE_AMP = 0.4;
export const MULTIMETER_DC_CURRENT_FUSE_RATING_AMP = 0.44;
export const MULTIMETER_DC_CURRENT_FUSE_I2T_LIMIT_AMP_SQUARED_SECOND = 0.1;
export const MULTIMETER_OPEN_FUSE_RESISTANCE_OHM = 1_000_000_000_000;
/** Deterministic educational autorange: 1 V open-circuit and 1 mA short-circuit. */
export const MULTIMETER_RESISTANCE_TEST_VOLTAGE_VOLT = 1;
export const MULTIMETER_RESISTANCE_SOURCE_RESISTANCE_OHM = 1_000;
export const MULTIMETER_RESISTANCE_MAX_RANGE_OHM = 50_000_000;

export type LinearDcStressState = 'normal' | 'warning' | 'overcurrent' | 'burned';

export interface LinearDcObservation {
  readonly current: number;
  readonly power: number;
  readonly stressState: LinearDcStressState;
  readonly currentUtilizationPercent?: number;
  readonly powerUtilizationPercent?: number;
  readonly internalResistanceOhm?: number;
  readonly internalPower?: number;
  readonly voltageSag?: number;
  readonly sourceOperatingMode?: 'delivering' | 'idle' | 'absorbing';
  readonly regulatedOutputEnabled?: boolean;
  readonly regulationMode?: RegulatedPowerSupplyMode;
  readonly voltageSetpointVolt?: number;
  readonly currentLimitAmp?: number;
  readonly temperatureCelsius?: number;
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
  readonly signalWaveform?: SignalGeneratorSettings['waveform'];
  readonly signalFrequencyHz?: number;
  readonly signalAmplitudeVpp?: number;
  readonly signalOffsetVolt?: number;
  readonly signalOutputEnabled?: boolean;
  readonly signalInstantaneousVolt?: number;
  readonly oscilloscopeInputResistanceOhm?: number;
  readonly oscilloscopeInputVoltageVolt?: number;
  /** Positive values enter the component through the named physical terminal. */
  readonly terminalCurrents: Readonly<Record<Terminal, number>>;
  readonly voltageConstraintResidual?: number;
  readonly diagnostics: readonly DeviceDiagnostic[];
}

function physicalTerminalPair(component: SchematicComponent): readonly [Terminal, Terminal] {
  if (!component.componentTypeId) return ['a', 'b'];
  if (component.componentTypeId === 'signal-generator') return ['signal', 'ground'];
  if (component.componentTypeId === 'oscilloscope') return ['signal', 'ground'];
  if (component.kind === 'source') {
    return component.pinIds?.includes('BAT+') ? ['BAT+', 'BAT-'] : ['positive', 'negative'];
  }
  if (component.componentTypeId === 'multimeter') return ['v-ohm-ma', 'com'];
  return component.componentTypeId ? ['lead-1', 'lead-2'] : ['a', 'b'];
}

function stressFromPercent(
  utilizationPercent: number,
  warningPercent: number,
): LinearDcStressState {
  if (utilizationPercent > 200.000_001) return 'burned';
  if (utilizationPercent > 100.000_001) return 'overcurrent';
  if (utilizationPercent >= warningPercent) return 'warning';
  return 'normal';
}

export interface ResistorParameters {
  readonly resistanceOhm: number;
  readonly powerRatingWatt: number;
}

export interface SourceParameters {
  readonly emfVolt: number;
  readonly internalResistanceOhm: number;
  readonly continuousCurrentAmp: number;
}

export type RegulatedPowerSupplyParameters = RegulatedPowerSupplySettings;

export interface FunctionGeneratorParameters extends SignalGeneratorSettings {
  readonly instantaneousVolt: number;
  readonly seriesResistanceOhm: number;
}

export interface OscilloscopeParameters {
  readonly inputResistanceOhm: number;
}

export interface MultimeterDcVoltageParameters {
  readonly inputResistanceOhm: number;
  readonly maxInputVoltageVolt: number;
}

export interface MultimeterDcCurrentParameters {
  readonly shuntResistanceOhm: number;
  readonly currentRangeAmp: number;
  readonly fuseRatingAmp: number;
  readonly fuseBlown: boolean;
}

export interface MultimeterResistanceParameters {
  readonly testVoltageVolt: number;
  readonly sourceResistanceOhm: number;
  readonly maxRangeOhm: number;
}

export function sourceInternalResistanceOhm(component: SchematicComponent): number {
  const configured = Number(component.stateProperties?.['internalResistanceOhm']);
  if (Number.isFinite(configured) && configured > 0) return configured;
  const typeId = component.componentTypeId ?? '';
  const holder = /^battery-holder-aa-(\d+)$/.exec(typeId);
  if (holder) return Math.max(1, Number(holder[1])) * FRESH_AA_INTERNAL_RESISTANCE_OHM;
  if (typeId === 'battery-3v') return FRESH_CR2032_INTERNAL_RESISTANCE_OHM;
  // Teaching approximation for an alkaline 6LR61. MN1604 specifies 1.7 ohm
  // at 1 kHz, not a measured DC curve. A configured resistance takes priority.
  if (typeId === 'battery-9v') return 1.7;
  if (!typeId) return LEGACY_SOURCE_RESISTANCE_OHM;
  return 0.1;
}

export function sourceContinuousCurrentAmp(component: SchematicComponent): number {
  const configured = Number(component.stateProperties?.['maxContinuousCurrentAmp']);
  if (Number.isFinite(configured) && configured > 0) return configured;
  const typeId = component.componentTypeId ?? '';
  if (typeId === 'battery-3v') return 0.003;
  if (/^battery-holder-aa-\d+$/.test(typeId)) return 1;
  return 1;
}

export function resistorPowerRatingWatt(component: SchematicComponent): number {
  const configured = Number(component.stateProperties?.['powerRatingWatt']);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_RESISTOR_POWER_RATING_W;
}

export const RESISTOR_DEVICE_MODEL: DeviceModel<ResistorParameters, LinearDcObservation> = {
  id: 'resistor',
  version: 1,
  analyses: ['dc'],
  validate(component) {
    return Number.isFinite(component.value) && component.value >= 0
      ? []
      : [{ code: 'invalid_resistance', message: 'Сопротивление должно быть конечным.' }];
  },
  normalize(component) {
    return {
      componentId: component.id,
      component,
      parameters: {
        resistanceOhm: Math.max(CLOSED_RESISTANCE_OHM, component.value),
        powerRatingWatt: resistorPowerRatingWatt(component),
      },
    };
  },
  stampDc(context, instance) {
    const left = context.node(instance.component, 'a');
    const right = context.node(instance.component, 'b');
    context.stampConductance(left, right, 1 / instance.parameters.resistanceOhm);
  },
  observe(instance, operatingPoint) {
    const currentAmp = operatingPoint.voltageDrop / instance.parameters.resistanceOhm;
    const powerWatt = Math.abs(currentAmp * operatingPoint.voltageDrop);
    const powerUtilizationPercent = (powerWatt / instance.parameters.powerRatingWatt) * 100;
    const [left, right] = physicalTerminalPair(instance.component);
    const label = instance.component.name ?? instance.component.id;
    const diagnostics: DeviceDiagnostic[] =
      powerUtilizationPercent > 100
        ? [
            {
              code: 'resistor_overload',
              severity: 'error',
              message: `${label}: мощность ${powerWatt.toFixed(3)} Вт превышает номинал ${instance.parameters.powerRatingWatt.toFixed(3)} Вт. Резистор перегревается и может выйти из строя.`,
              suggestedAction:
                'Увеличьте сопротивление или допустимую мощность резистора либо уменьшите напряжение питания.',
            },
          ]
        : powerUtilizationPercent >= RESISTOR_WARNING_PERCENT
          ? [
              {
                code: 'resistor_near_limit',
                severity: 'warning',
                message: `${label}: мощность ${powerWatt.toFixed(3)} Вт близка к номиналу ${instance.parameters.powerRatingWatt.toFixed(3)} Вт.`,
                suggestedAction: 'Оставьте запас по мощности или выберите более мощный резистор.',
              },
            ]
          : [];
    return {
      current: currentAmp,
      power: powerWatt,
      powerUtilizationPercent,
      stressState: stressFromPercent(powerUtilizationPercent, RESISTOR_WARNING_PERCENT),
      terminalCurrents: { [left]: currentAmp, [right]: -currentAmp },
      diagnostics,
    };
  },
};

// Capture at definition, never at a later consumer/driver construction boundary.
const resistorDefinitionIsOriginal = captureDeviceModelDefinition(RESISTOR_DEVICE_MODEL);

/** Package-internal admission only; generic live model dispatch remains unchanged. */
export function resistorDeviceModelHasOriginalDefinition(): boolean {
  return (
    resistorDefinitionIsOriginal() && rejectedLinearSelectorsAreOriginal.every((check) => check())
  );
}

export const SOURCE_DEVICE_MODEL: DeviceModel<SourceParameters, LinearDcObservation> = {
  id: 'ideal-dc-source',
  version: 1,
  analyses: ['dc'],
  validate(component) {
    return Number.isFinite(component.value) && component.value > 0
      ? []
      : [{ code: 'invalid_voltage', message: 'Напряжение должно быть больше нуля.' }];
  },
  normalize(component) {
    return {
      componentId: component.id,
      component,
      parameters: {
        emfVolt: component.value,
        internalResistanceOhm: sourceInternalResistanceOhm(component),
        continuousCurrentAmp: sourceContinuousCurrentAmp(component),
      },
    };
  },
  stampDc(context, instance) {
    const positive = context.node(instance.component, 'a');
    const negative = context.node(instance.component, 'b');
    context.stampVoltageSource(
      instance.componentId,
      positive,
      negative,
      instance.parameters.emfVolt,
      instance.parameters.internalResistanceOhm,
    );
  },
  observe(instance, operatingPoint) {
    const currentAmp = operatingPoint.current;
    const sourceOperatingMode =
      currentAmp > 1e-9 ? 'delivering' : currentAmp < -1e-9 ? 'absorbing' : 'idle';
    const currentUtilizationPercent =
      (Math.abs(currentAmp) / instance.parameters.continuousCurrentAmp) * 100;
    const [positive, negative] = physicalTerminalPair(instance.component);
    const battery = batteryCase(instance.component.componentTypeId) !== undefined;
    const diagnostics: DeviceDiagnostic[] =
      currentUtilizationPercent > 100.000_001
        ? [
            {
              code: 'source_overload',
              severity: battery ? 'warning' : 'error',
              message: `${instance.component.name ?? instance.component.id}: ток ${Math.abs(currentAmp).toFixed(3)} А превышает длительный предел ${instance.parameters.continuousCurrentAmp.toFixed(3)} А. Источник нагревается, а напряжение на клеммах проседает.`,
              suggestedAction: 'Уберите короткое замыкание или уменьшите нагрузку.',
            },
          ]
        : [];
    return {
      current: currentAmp,
      power: Math.abs(currentAmp * operatingPoint.voltageDrop),
      currentUtilizationPercent,
      stressState:
        // A hard short still gets a destructive preview before the clock
        // starts. Once running, health follows the case temperature.
        battery &&
        (instance.component.componentTypeId === 'battery-3v' ||
          Math.abs(operatingPoint.voltageDrop) > 1e-9) &&
        currentUtilizationPercent > 100.000_001
          ? 'overcurrent'
          : stressFromPercent(currentUtilizationPercent, 80),
      internalResistanceOhm: instance.parameters.internalResistanceOhm,
      internalPower: currentAmp * currentAmp * instance.parameters.internalResistanceOhm,
      voltageSag: Math.abs(currentAmp) * instance.parameters.internalResistanceOhm,
      sourceOperatingMode,
      terminalCurrents: { [positive]: -currentAmp, [negative]: currentAmp },
      voltageConstraintResidual: Math.abs(
        operatingPoint.voltageDrop -
          (instance.parameters.emfVolt - currentAmp * instance.parameters.internalResistanceOhm),
      ),
      diagnostics,
    };
  },
};

export const FUNCTION_GENERATOR_DEVICE_MODEL: DeviceModel<
  FunctionGeneratorParameters,
  LinearDcObservation
> = {
  id: 'function-generator',
  version: 1,
  analyses: ['dc'],
  validate(component) {
    const message = signalGeneratorValidationMessage(component);
    return message ? [{ code: 'invalid_signal_generator', message }] : [];
  },
  normalize(component) {
    const settings = signalGeneratorSettings(component);
    return {
      componentId: component.id,
      component,
      parameters: {
        ...settings,
        instantaneousVolt: component.value,
        seriesResistanceOhm: settings.outputEnabled
          ? settings.outputResistanceOhm
          : SIGNAL_GENERATOR_DISABLED_OUTPUT_RESISTANCE_OHM,
      },
    };
  },
  stampDc(context, instance) {
    context.stampVoltageSource(
      instance.componentId,
      context.node(instance.component, 'a'),
      context.node(instance.component, 'b'),
      instance.parameters.outputEnabled ? instance.parameters.instantaneousVolt : 0,
      instance.parameters.seriesResistanceOhm,
    );
  },
  observe(instance, operatingPoint) {
    const currentAmp = instance.parameters.outputEnabled ? operatingPoint.current : 0;
    const currentUtilizationPercent =
      (Math.abs(currentAmp) / instance.parameters.continuousCurrentAmp) * 100;
    const [signal, ground] = physicalTerminalPair(instance.component);
    const overloaded = currentUtilizationPercent > 100.000_001;
    return {
      current: currentAmp,
      power: Math.abs(currentAmp * operatingPoint.voltageDrop),
      stressState: stressFromPercent(currentUtilizationPercent, 80),
      currentUtilizationPercent,
      internalResistanceOhm: instance.parameters.outputResistanceOhm,
      internalPower: currentAmp * currentAmp * instance.parameters.outputResistanceOhm,
      sourceOperatingMode:
        currentAmp > 1e-9 ? 'delivering' : currentAmp < -1e-9 ? 'absorbing' : 'idle',
      signalWaveform: instance.parameters.waveform,
      signalFrequencyHz: instance.parameters.frequencyHz,
      signalAmplitudeVpp: instance.parameters.amplitudeVpp,
      signalOffsetVolt: instance.parameters.dcOffsetVolt,
      signalOutputEnabled: instance.parameters.outputEnabled,
      signalInstantaneousVolt: instance.parameters.outputEnabled
        ? instance.parameters.instantaneousVolt
        : 0,
      terminalCurrents: { [signal]: -currentAmp, [ground]: currentAmp },
      voltageConstraintResidual: Math.abs(
        operatingPoint.voltageDrop -
          ((instance.parameters.outputEnabled ? instance.parameters.instantaneousVolt : 0) -
            operatingPoint.current * instance.parameters.seriesResistanceOhm),
      ),
      diagnostics: overloaded
        ? [
            {
              code: 'signal_generator_overload',
              severity: 'error',
              message: `${instance.component.name ?? 'Генератор'}: выходной ток ${Math.abs(currentAmp).toFixed(3)} А превышает предел ${instance.parameters.continuousCurrentAmp.toFixed(3)} А.`,
              suggestedAction: 'Уберите короткое замыкание или увеличьте сопротивление нагрузки.',
            },
          ]
        : [],
    };
  },
};

export const OSCILLOSCOPE_DEVICE_MODEL: DeviceModel<OscilloscopeParameters, LinearDcObservation> = {
  id: 'oscilloscope',
  version: 1,
  analyses: ['dc'],
  validate(component) {
    return component.componentTypeId === 'oscilloscope'
      ? []
      : [{ code: 'invalid_oscilloscope', message: 'Профиль предназначен для осциллографа.' }];
  },
  normalize(component) {
    return {
      componentId: component.id,
      component,
      parameters: { inputResistanceOhm: OSCILLOSCOPE_INPUT_RESISTANCE_OHM },
    };
  },
  stampDc(context, instance) {
    context.stampConductance(
      context.node(instance.component, 'a'),
      context.node(instance.component, 'b'),
      1 / instance.parameters.inputResistanceOhm,
    );
  },
  observe(instance, operatingPoint) {
    const currentAmp = operatingPoint.voltageDrop / instance.parameters.inputResistanceOhm;
    const [signal, ground] = physicalTerminalPair(instance.component);
    return {
      current: currentAmp,
      power: Math.abs(currentAmp * operatingPoint.voltageDrop),
      stressState: 'normal',
      oscilloscopeInputResistanceOhm: instance.parameters.inputResistanceOhm,
      oscilloscopeInputVoltageVolt: operatingPoint.voltageDrop,
      terminalCurrents: { [signal]: currentAmp, [ground]: -currentAmp },
      diagnostics: [],
    };
  },
};

export const REGULATED_POWER_SUPPLY_DEVICE_MODEL: DeviceModel<
  RegulatedPowerSupplyParameters,
  LinearDcObservation
> = {
  id: 'regulated-dc-supply',
  version: 1,
  analyses: ['dc'],
  validate(component) {
    const message = regulatedPowerSupplyValidationMessage(component);
    return message ? [{ code: 'invalid_regulated_supply', message }] : [];
  },
  normalize(component) {
    return {
      componentId: component.id,
      component,
      parameters: regulatedPowerSupplySettings(component),
    };
  },
  stampDc(context, instance) {
    const positive = context.node(instance.component, 'a');
    const negative = context.node(instance.component, 'b');
    const mode: RegulatedPowerSupplyMode = instance.parameters.outputEnabled ? 'cv' : 'off';
    const stamp = regulatedPowerSupplyStamp(instance.parameters, mode);
    context.stampVoltageSource(
      instance.componentId,
      positive,
      negative,
      stamp.emfVolt,
      stamp.seriesResistanceOhm,
    );
  },
  observe(instance, operatingPoint) {
    const mode = instance.parameters.outputEnabled ? 'cv' : 'off';
    return observeRegulatedPowerSupply(instance, mode, operatingPoint);
  },
};

export function regulatedPowerSupplyStampForMode(
  instance: NormalizedDevice<RegulatedPowerSupplyParameters>,
  mode: RegulatedPowerSupplyMode,
) {
  return regulatedPowerSupplyStamp(instance.parameters, mode);
}

export function nextRegulatedPowerSupplyMode(
  instance: NormalizedDevice<RegulatedPowerSupplyParameters>,
  previousMode: RegulatedPowerSupplyMode,
  deliveredCurrentAmp: number,
  outputVoltageVolt: number,
): RegulatedPowerSupplyMode {
  return regulatedPowerSupplyModeForOperatingPoint(
    instance.parameters,
    previousMode,
    deliveredCurrentAmp,
    outputVoltageVolt,
  );
}

export function observeRegulatedPowerSupply(
  instance: NormalizedDevice<RegulatedPowerSupplyParameters>,
  mode: RegulatedPowerSupplyMode,
  operatingPoint: { readonly voltageDrop: number; readonly current: number },
): LinearDcObservation {
  const currentAmp = mode === 'off' ? 0 : operatingPoint.current;
  const outputVoltageVolt = mode === 'off' ? 0 : operatingPoint.voltageDrop;
  const sourceOperatingMode =
    currentAmp > 1e-9 ? 'delivering' : currentAmp < -1e-9 ? 'absorbing' : 'idle';
  const currentUtilizationPercent =
    instance.parameters.currentLimitAmp <= 0
      ? Math.abs(currentAmp) <= 1e-9
        ? 0
        : 100
      : (Math.abs(currentAmp) / instance.parameters.currentLimitAmp) * 100;
  const [positive, negative] = physicalTerminalPair(instance.component);
  const stamp = regulatedPowerSupplyStamp(instance.parameters, mode);
  const controlLossWatt =
    Math.max(0, instance.parameters.voltageSetpointVolt - Math.max(0, outputVoltageVolt)) *
    Math.max(0, currentAmp);
  const conductorLossWatt = currentAmp * currentAmp * instance.parameters.outputResistanceOhm;
  const reverseCurrent = currentAmp < -1e-6;
  return {
    current: currentAmp,
    power: Math.abs(currentAmp * outputVoltageVolt),
    currentUtilizationPercent,
    stressState: reverseCurrent ? 'warning' : 'normal',
    internalResistanceOhm: instance.parameters.outputResistanceOhm,
    internalPower: controlLossWatt + conductorLossWatt,
    voltageSag: Math.max(0, instance.parameters.voltageSetpointVolt - outputVoltageVolt),
    sourceOperatingMode,
    regulatedOutputEnabled: instance.parameters.outputEnabled,
    regulationMode: mode,
    voltageSetpointVolt: instance.parameters.voltageSetpointVolt,
    currentLimitAmp: instance.parameters.currentLimitAmp,
    temperatureCelsius: regulatedPowerSupplyTemperatureCelsius(
      instance.parameters,
      mode,
      outputVoltageVolt,
      currentAmp,
    ),
    terminalCurrents: { [positive]: -currentAmp, [negative]: currentAmp },
    voltageConstraintResidual: Math.abs(
      operatingPoint.voltageDrop -
        (stamp.emfVolt - operatingPoint.current * stamp.seriesResistanceOhm),
    ),
    diagnostics: reverseCurrent
      ? [
          {
            code: 'regulated_supply_reverse_current',
            severity: 'warning',
            message: `${instance.component.name ?? 'Лабораторный источник'}: обнаружен обратный ток ${Math.abs(currentAmp).toFixed(3)} А.`,
            suggestedAction:
              'Проверьте полярность и не соединяйте включённые источники навстречу друг другу.',
          },
        ]
      : [],
  };
}

export const MULTIMETER_DC_VOLTAGE_DEVICE_MODEL: DeviceModel<
  MultimeterDcVoltageParameters,
  LinearDcObservation
> = {
  id: 'digital-multimeter',
  version: 2,
  analyses: ['dc'],
  validate(component) {
    return component.componentTypeId === 'multimeter'
      ? []
      : [{ code: 'invalid_multimeter', message: 'Профиль предназначен для мультиметра.' }];
  },
  normalize(component) {
    return {
      componentId: component.id,
      component,
      parameters: {
        inputResistanceOhm: MULTIMETER_DC_INPUT_RESISTANCE_OHM,
        maxInputVoltageVolt: MULTIMETER_DC_MAX_INPUT_VOLTAGE,
      },
    };
  },
  stampDc(context, instance) {
    const positive = context.node(instance.component, 'a');
    const common = context.node(instance.component, 'b');
    context.stampConductance(positive, common, 1 / instance.parameters.inputResistanceOhm);
  },
  observe(instance, operatingPoint) {
    const currentAmp = operatingPoint.voltageDrop / instance.parameters.inputResistanceOhm;
    const overload = Math.abs(operatingPoint.voltageDrop) > instance.parameters.maxInputVoltageVolt;
    const [positive, common] = physicalTerminalPair(instance.component);
    const label = instance.component.name ?? 'Мультиметр';
    return {
      current: currentAmp,
      power: Math.abs(currentAmp * operatingPoint.voltageDrop),
      // Input protection is reported explicitly as OL; do not reuse the
      // thermal damage states of loads for an instrument input.
      stressState: 'normal' as const,
      measurementMode: 'dc-voltage' as const,
      measuredValue: operatingPoint.voltageDrop,
      measurementUnit: 'V' as const,
      meterInputResistanceOhm: instance.parameters.inputResistanceOhm,
      meterOverload: overload,
      terminalCurrents: { [positive]: currentAmp, [common]: -currentAmp },
      diagnostics: overload
        ? [
            {
              code: 'multimeter_overload',
              severity: 'error' as const,
              message: `${label}: входное напряжение ${Math.abs(operatingPoint.voltageDrop).toFixed(1)} В превышает предел ${instance.parameters.maxInputVoltageVolt.toFixed(0)} В.`,
              suggestedAction: 'Отключите щупы или уменьшите измеряемое напряжение.',
            },
          ]
        : [],
    };
  },
};

export const MULTIMETER_DC_CURRENT_DEVICE_MODEL: DeviceModel<
  MultimeterDcCurrentParameters,
  LinearDcObservation
> = {
  id: 'digital-multimeter',
  version: 2,
  analyses: ['dc'],
  validate(component) {
    return component.componentTypeId === 'multimeter'
      ? []
      : [{ code: 'invalid_multimeter', message: 'Профиль предназначен для мультиметра.' }];
  },
  normalize(component) {
    return {
      componentId: component.id,
      component,
      parameters: {
        shuntResistanceOhm: MULTIMETER_DC_CURRENT_SHUNT_RESISTANCE_OHM,
        currentRangeAmp: MULTIMETER_DC_CURRENT_RANGE_AMP,
        fuseRatingAmp: MULTIMETER_DC_CURRENT_FUSE_RATING_AMP,
        fuseBlown: component.stateProperties?.['meterFuseBlownRuntime'] === true,
      },
    };
  },
  stampDc(context, instance) {
    const input = context.node(instance.component, 'a');
    const common = context.node(instance.component, 'b');
    const resistance = instance.parameters.fuseBlown
      ? MULTIMETER_OPEN_FUSE_RESISTANCE_OHM
      : instance.parameters.shuntResistanceOhm;
    context.stampConductance(input, common, 1 / resistance);
  },
  observe(instance, operatingPoint) {
    const resistance = instance.parameters.fuseBlown
      ? MULTIMETER_OPEN_FUSE_RESISTANCE_OHM
      : instance.parameters.shuntResistanceOhm;
    const currentAmp = operatingPoint.voltageDrop / resistance;
    const absoluteCurrentAmp = Math.abs(currentAmp);
    const overload =
      instance.parameters.fuseBlown || absoluteCurrentAmp > instance.parameters.currentRangeAmp;
    const [input, common] = physicalTerminalPair(instance.component);
    const label = instance.component.name ?? 'Мультиметр';
    const diagnostics: DeviceDiagnostic[] = instance.parameters.fuseBlown
      ? [
          {
            code: 'multimeter_fuse_blown',
            severity: 'error',
            message: `${label}: предохранитель токового входа перегорел, цепь разомкнута.`,
            suggestedAction:
              'Остановите моделирование, устраните неправильное подключение и запустите его снова.',
          },
        ]
      : overload
        ? [
            {
              code: 'multimeter_overload',
              severity: 'error',
              message: `${label}: ток ${absoluteCurrentAmp.toFixed(3)} А превышает диапазон ${instance.parameters.currentRangeAmp.toFixed(1)} А.`,
              suggestedAction:
                'Подключайте амперметр последовательно с нагрузкой, а не параллельно источнику.',
            },
          ]
        : [];
    return {
      current: currentAmp,
      power: Math.abs(currentAmp * operatingPoint.voltageDrop),
      stressState: 'normal' as const,
      measurementMode: 'dc-current' as const,
      measuredValue: currentAmp,
      measurementUnit: 'A' as const,
      meterShuntResistanceOhm: instance.parameters.shuntResistanceOhm,
      meterBurdenVoltageVolt: instance.parameters.fuseBlown
        ? 0
        : Math.abs(currentAmp) * instance.parameters.shuntResistanceOhm,
      meterFuseRatingAmp: instance.parameters.fuseRatingAmp,
      meterFuseState: instance.parameters.fuseBlown ? ('blown' as const) : ('intact' as const),
      meterOverload: overload,
      terminalCurrents: { [input]: currentAmp, [common]: -currentAmp },
      diagnostics,
    };
  },
};

export const MULTIMETER_RESISTANCE_DEVICE_MODEL: DeviceModel<
  MultimeterResistanceParameters,
  LinearDcObservation
> = {
  id: 'digital-multimeter',
  version: 3,
  analyses: ['dc'],
  validate(component) {
    return component.componentTypeId === 'multimeter'
      ? []
      : [{ code: 'invalid_multimeter', message: 'Профиль предназначен для мультиметра.' }];
  },
  normalize(component) {
    return {
      componentId: component.id,
      component,
      parameters: {
        testVoltageVolt: MULTIMETER_RESISTANCE_TEST_VOLTAGE_VOLT,
        sourceResistanceOhm: MULTIMETER_RESISTANCE_SOURCE_RESISTANCE_OHM,
        maxRangeOhm: MULTIMETER_RESISTANCE_MAX_RANGE_OHM,
      },
    };
  },
  stampDc(context, instance) {
    const positive = context.node(instance.component, 'a');
    const common = context.node(instance.component, 'b');
    context.stampVoltageSource(
      instance.componentId,
      positive,
      common,
      instance.parameters.testVoltageVolt,
      instance.parameters.sourceResistanceOhm,
    );
  },
  observe(instance, operatingPoint) {
    const deliveredCurrentAmp = Math.abs(operatingPoint.current);
    const calculatedResistanceOhm =
      deliveredCurrentAmp <= 1e-15
        ? instance.parameters.maxRangeOhm
        : Math.abs(operatingPoint.voltageDrop / deliveredCurrentAmp);
    const openCircuit =
      deliveredCurrentAmp <= 1e-12 ||
      calculatedResistanceOhm > instance.parameters.maxRangeOhm * (1 + 1e-9);
    const measuredResistanceOhm = openCircuit
      ? instance.parameters.maxRangeOhm
      : Math.max(0, calculatedResistanceOhm);
    const [positive, common] = physicalTerminalPair(instance.component);
    return {
      // The internal source delivers current through V/Ω/mA, so conventional
      // current entering the meter at that terminal is negative.
      current: -deliveredCurrentAmp,
      power: Math.abs(operatingPoint.voltageDrop * deliveredCurrentAmp),
      stressState: 'normal' as const,
      measurementMode: 'resistance' as const,
      measuredValue: measuredResistanceOhm,
      measurementUnit: 'Ω' as const,
      meterTestVoltageVolt: instance.parameters.testVoltageVolt,
      meterTestCurrentAmp: deliveredCurrentAmp,
      meterResistanceRangeOhm: instance.parameters.maxRangeOhm,
      meterOpenCircuit: openCircuit,
      meterExternalPowerPresent: false,
      meterOverload: false,
      terminalCurrents: { [positive]: -deliveredCurrentAmp, [common]: deliveredCurrentAmp },
      diagnostics: [],
    };
  },
};

export const batteryModelIsOriginal = captureDeviceModelDefinition(SOURCE_DEVICE_MODEL);

// These factories read id before rejecting a strict UNO/LED identity. Their
// unused callbacks remain mutable and are deliberately outside this authority.
const rejectedLinearSelectorsAreOriginal = [
  SOURCE_DEVICE_MODEL,
  REGULATED_POWER_SUPPLY_DEVICE_MODEL,
  FUNCTION_GENERATOR_DEVICE_MODEL,
  OSCILLOSCOPE_DEVICE_MODEL,
  MULTIMETER_DC_VOLTAGE_DEVICE_MODEL,
  MULTIMETER_DC_CURRENT_DEVICE_MODEL,
  MULTIMETER_RESISTANCE_DEVICE_MODEL,
].map((model) => captureDeviceModelOwnDataProperty(model, 'id'));

export interface ResistorDevice {
  readonly model: typeof RESISTOR_DEVICE_MODEL;
  readonly instance: NormalizedDevice<ResistorParameters>;
}

export interface SourceDevice {
  readonly model: typeof SOURCE_DEVICE_MODEL;
  readonly instance: NormalizedDevice<SourceParameters>;
}

export interface RegulatedPowerSupplyDevice {
  readonly model: typeof REGULATED_POWER_SUPPLY_DEVICE_MODEL;
  readonly instance: NormalizedDevice<RegulatedPowerSupplyParameters>;
}

export interface FunctionGeneratorDevice {
  readonly model: typeof FUNCTION_GENERATOR_DEVICE_MODEL;
  readonly instance: NormalizedDevice<FunctionGeneratorParameters>;
}

export interface OscilloscopeDevice {
  readonly model: typeof OSCILLOSCOPE_DEVICE_MODEL;
  readonly instance: NormalizedDevice<OscilloscopeParameters>;
}

export interface MultimeterDcVoltageDevice {
  readonly model: typeof MULTIMETER_DC_VOLTAGE_DEVICE_MODEL;
  readonly instance: NormalizedDevice<MultimeterDcVoltageParameters>;
}

export interface MultimeterDcCurrentDevice {
  readonly model: typeof MULTIMETER_DC_CURRENT_DEVICE_MODEL;
  readonly instance: NormalizedDevice<MultimeterDcCurrentParameters>;
}

export interface MultimeterResistanceDevice {
  readonly model: typeof MULTIMETER_RESISTANCE_DEVICE_MODEL;
  readonly instance: NormalizedDevice<MultimeterResistanceParameters>;
}

export type LinearDcDevice =
  | ResistorDevice
  | SourceDevice
  | RegulatedPowerSupplyDevice
  | FunctionGeneratorDevice
  | OscilloscopeDevice
  | MultimeterDcVoltageDevice
  | MultimeterDcCurrentDevice
  | MultimeterResistanceDevice;

export function isResistorDevice(device: LinearDcDevice): device is ResistorDevice {
  return device.model === RESISTOR_DEVICE_MODEL;
}

export function isSourceDevice(device: LinearDcDevice): device is SourceDevice {
  return device.model === SOURCE_DEVICE_MODEL;
}

export function isRegulatedPowerSupplyDevice(
  device: LinearDcDevice,
): device is RegulatedPowerSupplyDevice {
  return device.model === REGULATED_POWER_SUPPLY_DEVICE_MODEL;
}

export function isFunctionGeneratorDevice(
  device: LinearDcDevice,
): device is FunctionGeneratorDevice {
  return device.model === FUNCTION_GENERATOR_DEVICE_MODEL;
}

export function isOscilloscopeDevice(device: LinearDcDevice): device is OscilloscopeDevice {
  return device.model === OSCILLOSCOPE_DEVICE_MODEL;
}

export function isAnySourceDevice(
  device: LinearDcDevice,
): device is SourceDevice | RegulatedPowerSupplyDevice | FunctionGeneratorDevice {
  return (
    isSourceDevice(device) ||
    isRegulatedPowerSupplyDevice(device) ||
    isFunctionGeneratorDevice(device)
  );
}

export function isMultimeterDcVoltageDevice(
  device: LinearDcDevice,
): device is MultimeterDcVoltageDevice {
  return device.model === MULTIMETER_DC_VOLTAGE_DEVICE_MODEL;
}

export function isMultimeterDcCurrentDevice(
  device: LinearDcDevice,
): device is MultimeterDcCurrentDevice {
  return device.model === MULTIMETER_DC_CURRENT_DEVICE_MODEL;
}

export function isMultimeterResistanceDevice(
  device: LinearDcDevice,
): device is MultimeterResistanceDevice {
  return device.model === MULTIMETER_RESISTANCE_DEVICE_MODEL;
}

export function createLinearDcDevice(component: SchematicComponent): LinearDcDevice | null {
  if (!componentModelIdentityIsInstalled(component)) return null;
  const identity = electricalModelIdentityForComponent(component);
  if (identity.electricalModelId === RESISTOR_DEVICE_MODEL.id) {
    return { model: RESISTOR_DEVICE_MODEL, instance: RESISTOR_DEVICE_MODEL.normalize(component) };
  }
  if (identity.electricalModelId === SOURCE_DEVICE_MODEL.id) {
    return { model: SOURCE_DEVICE_MODEL, instance: SOURCE_DEVICE_MODEL.normalize(component) };
  }
  if (identity.electricalModelId === REGULATED_POWER_SUPPLY_DEVICE_MODEL.id) {
    return {
      model: REGULATED_POWER_SUPPLY_DEVICE_MODEL,
      instance: REGULATED_POWER_SUPPLY_DEVICE_MODEL.normalize(component),
    };
  }
  if (identity.electricalModelId === FUNCTION_GENERATOR_DEVICE_MODEL.id) {
    return {
      model: FUNCTION_GENERATOR_DEVICE_MODEL,
      instance: FUNCTION_GENERATOR_DEVICE_MODEL.normalize(component),
    };
  }
  if (identity.electricalModelId === OSCILLOSCOPE_DEVICE_MODEL.id) {
    return {
      model: OSCILLOSCOPE_DEVICE_MODEL,
      instance: OSCILLOSCOPE_DEVICE_MODEL.normalize(component),
    };
  }
  if (
    identity.electricalModelId === MULTIMETER_DC_VOLTAGE_DEVICE_MODEL.id &&
    component.stateProperties?.['measurementMode'] === 'dc-current'
  ) {
    return {
      model: MULTIMETER_DC_CURRENT_DEVICE_MODEL,
      instance: MULTIMETER_DC_CURRENT_DEVICE_MODEL.normalize(component),
    };
  }
  if (
    identity.electricalModelId === MULTIMETER_DC_VOLTAGE_DEVICE_MODEL.id &&
    component.stateProperties?.['measurementMode'] === 'resistance'
  ) {
    return {
      model: MULTIMETER_RESISTANCE_DEVICE_MODEL,
      instance: MULTIMETER_RESISTANCE_DEVICE_MODEL.normalize(component),
    };
  }
  if (identity.electricalModelId === MULTIMETER_DC_VOLTAGE_DEVICE_MODEL.id) {
    return {
      model: MULTIMETER_DC_VOLTAGE_DEVICE_MODEL,
      instance: MULTIMETER_DC_VOLTAGE_DEVICE_MODEL.normalize(component),
    };
  }
  return null;
}
