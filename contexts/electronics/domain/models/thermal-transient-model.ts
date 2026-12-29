import type { SchematicComponent } from '../document.js';
import type { ComponentResult } from '../solver.js';
import { PHOTORESISTOR_PROFILE } from '../photoresistor-model.js';
import { isElectrolyticCapacitor } from './capacitor-transient-model.js';
import {
  INCANDESCENT_LAMP_PROFILE,
  INCANDESCENT_LAMP_THERMAL_PROFILE,
} from './incandescent-lamp-model.js';
import { captureDeviceModelDefinition } from './device-model.js';

export interface ThermalProfile {
  readonly caseKelvinPerWatt?: number;
  readonly id: string;
  readonly ambientCelsius: number;
  readonly thermalTimeConstantSeconds: number;
  readonly ratedTemperatureRiseCelsius: number;
  readonly temperatureLoadExponent: number;
  readonly warningTemperatureCelsius: number;
  readonly overheatTemperatureCelsius: number;
  readonly failureTemperatureCelsius: number;
  readonly destructiveLoadRatio: number;
  readonly failureDelayAtDestructiveSeconds: number;
}

export interface ThermalObservation {
  readonly temperatureCelsius: number;
  readonly accumulatedDamage: number;
  readonly loadRatio: number;
  readonly failed: boolean;
  readonly state: 'normal' | 'warning' | 'overheated' | 'failed';
}

const PROFILES = {
  source: {
    id: 'generic-battery-source-thermal@1',
    ambientCelsius: 25,
    thermalTimeConstantSeconds: 12,
    ratedTemperatureRiseCelsius: 35,
    temperatureLoadExponent: 2,
    warningTemperatureCelsius: 65,
    overheatTemperatureCelsius: 90,
    failureTemperatureCelsius: 125,
    destructiveLoadRatio: 3,
    failureDelayAtDestructiveSeconds: 2,
  },
  resistor: {
    id: 'generic-axial-resistor-thermal@1',
    ambientCelsius: 25,
    thermalTimeConstantSeconds: 4,
    ratedTemperatureRiseCelsius: 55,
    temperatureLoadExponent: 1,
    warningTemperatureCelsius: 85,
    overheatTemperatureCelsius: 125,
    failureTemperatureCelsius: 180,
    destructiveLoadRatio: 4,
    failureDelayAtDestructiveSeconds: 0.8,
  },
  junction: {
    id: 'generic-small-signal-junction-thermal@1',
    ambientCelsius: 25,
    // A severe LED overload must be visible as a warning before the package
    // fails.  Five seconds is still a small-junction thermal response, while
    // avoiding a one-frame warning that turns into a starburst before a user
    // can inspect it.
    thermalTimeConstantSeconds: 5,
    ratedTemperatureRiseCelsius: 35,
    temperatureLoadExponent: 1,
    warningTemperatureCelsius: 80,
    overheatTemperatureCelsius: 115,
    failureTemperatureCelsius: 150,
    destructiveLoadRatio: 6,
    failureDelayAtDestructiveSeconds: 4,
  },
  transistor: {
    id: 'generic-to92-thermal@1',
    ambientCelsius: 25,
    thermalTimeConstantSeconds: 1.8,
    ratedTemperatureRiseCelsius: 60,
    temperatureLoadExponent: 1,
    warningTemperatureCelsius: 90,
    overheatTemperatureCelsius: 125,
    failureTemperatureCelsius: 150,
    destructiveLoadRatio: 2,
    failureDelayAtDestructiveSeconds: 0.35,
  },
  capacitor: {
    id: 'generic-electrolytic-capacitor-thermal@1',
    ambientCelsius: 25,
    thermalTimeConstantSeconds: 8,
    ratedTemperatureRiseCelsius: 25,
    temperatureLoadExponent: 2,
    warningTemperatureCelsius: 70,
    overheatTemperatureCelsius: 95,
    failureTemperatureCelsius: 125,
    destructiveLoadRatio: 1.5,
    failureDelayAtDestructiveSeconds: 1.5,
  },
} as const satisfies Record<string, ThermalProfile>;

// A CR2032 has no timed overcurrent cut-out. Its electrical model already
// accounts for terminal sag and I²R loss. Estimate case temperature with a
// lumped 3 J/K heat capacity (about 3 g) and 120 K/W to still air. These
// are teaching estimates, not a measured discharge or safety profile.
const COIN_CASE_KELVIN_PER_WATT = 120;
const CR2032: ThermalProfile = {
  caseKelvinPerWatt: COIN_CASE_KELVIN_PER_WATT,
  ...PROFILES.source,
  id: 'cr2032-internal-loss-thermal@1',
  thermalTimeConstantSeconds: 3 * COIN_CASE_KELVIN_PER_WATT,
  warningTemperatureCelsius: 45,
  overheatTemperatureCelsius: 60,
};

// Approximate passive cooling, not a protection circuit. Series cells share
// the pack's I²R loss. Doubling the number doubles heat capacity and area.
const batteryCases = new Map<string, ThermalProfile>([
  ['battery-3v', CR2032],
  [
    'battery-9v',
    {
      ...CR2032,
      id: 'alkaline-9v-internal-loss@1',
      caseKelvinPerWatt: 30,
      thermalTimeConstantSeconds: 30 * 40,
    },
  ],
]);
for (const n of [1, 2, 3, 4, 6, 8]) {
  batteryCases.set('battery-holder-aa-' + n, {
    ...CR2032,
    id: 'alkaline-aa-' + n + '-internal-loss@1',
    caseKelvinPerWatt: 40 / n,
    thermalTimeConstantSeconds: 40 * 20,
  });
}
// Lumped cell model for the nominal 18650 preset. Approximate 45 J/K
// per cell and 30 K/W to ambient. Series cells share the total I²R loss.
const liIonCases = new Map(
  [1, 2].map(
    (n) =>
      [
        'battery-holder-aa-' + n,
        {
          ...CR2032,
          id: 'li-ion-18650-' + n + '-internal-loss@1',
          caseKelvinPerWatt: 30 / n,
          thermalTimeConstantSeconds: 30 * 45,
        },
      ] as const,
  ),
);
export function batteryCase(typeId: string | undefined): ThermalProfile | undefined {
  return typeId ? batteryCases.get(typeId) : undefined;
}

function batteryHeating(
  profile: ThermalProfile,
  result: ComponentResult,
  initial: number,
  seconds: number,
): ThermalObservation {
  const lossWatt =
    result.internalPower ?? result.current ** 2 * (result.internalResistanceOhm ?? 0);
  const equilibrium = profile.ambientCelsius + lossWatt * profile.caseKelvinPerWatt!;
  const temperatureCelsius =
    initial + (equilibrium - initial) * -Math.expm1(-seconds / profile.thermalTimeConstantSeconds);
  const loadRatio = (result.currentUtilizationPercent ?? 0) / 100;
  return {
    temperatureCelsius,
    loadRatio,
    accumulatedDamage: 0,
    failed: false,
    state:
      temperatureCelsius >= profile.overheatTemperatureCelsius
        ? 'overheated'
        : temperatureCelsius >= profile.warningTemperatureCelsius || loadRatio > 1
          ? 'warning'
          : 'normal',
  };
}

export const breadboardThermalProfilesAreOriginal = captureDeviceModelDefinition([
  ...batteryCases.values(),
  ...liIonCases.values(),
  INCANDESCENT_LAMP_PROFILE,
  INCANDESCENT_LAMP_THERMAL_PROFILE,
]);

const strictThermalDefinitionsAreOriginal = captureDeviceModelDefinition([
  PROFILES.resistor,
  PROFILES.junction,
]);

/** The strict Arduino/resistor/ordinary LED route reaches only these two profiles. */
export function strictThermalProfilesHaveOriginalDefinition(): boolean {
  return strictThermalDefinitionsAreOriginal();
}

export function thermalProfileFor(component: SchematicComponent): ThermalProfile | null {
  if (isElectrolyticCapacitor(component)) return PROFILES.capacitor;
  switch (component.kind) {
    case 'source':
      if (component.stateProperties?.['cellFormat'] === '18650') {
        const pack = liIonCases.get(component.componentTypeId ?? '');
        if (pack) return pack;
      }
      return batteryCase(component.componentTypeId) ?? PROFILES.source;
    case 'resistor':
      return PROFILES.resistor;
    case 'photoresistor':
      return PHOTORESISTOR_PROFILE.thermal;
    case 'led':
    case 'diode':
      return PROFILES.junction;
    case 'transistor':
      return PROFILES.transistor;
    case 'lamp':
      return INCANDESCENT_LAMP_THERMAL_PROFILE;
    default:
      return null;
  }
}

export function thermalProfileKey(component: SchematicComponent, profile: ThermalProfile): string {
  return [
    profile.id,
    component.componentTypeId ?? component.kind,
    component.value,
    component.stateProperties?.['powerRatingWatt'] ?? '',
    component.stateProperties?.['continuousCurrentAmp'] ?? '',
    component.stateProperties?.['maxCollectorCurrent'] ?? '',
    component.stateProperties?.['maxPower'] ?? '',
    component.stateProperties?.['voltageRatingVolt'] ?? '',
    component.modelProfileId ?? '',
    component.modelProfileVersion ?? '',
  ].join('|');
}

function electricalLoadRatio(result: ComponentResult, profile: ThermalProfile): number {
  const utilization = Math.max(
    0,
    result.currentUtilizationPercent ?? 0,
    result.powerUtilizationPercent ?? 0,
  );
  let ratio = utilization / 100;
  if (result.continuousCurrentLimitAmp && result.destructiveCurrentLimitAmp) {
    const physicalDestructiveRatio =
      result.destructiveCurrentLimitAmp / result.continuousCurrentLimitAmp;
    if (Number.isFinite(physicalDestructiveRatio) && physicalDestructiveRatio > 1) {
      ratio *= profile.destructiveLoadRatio / physicalDestructiveRatio;
    }
  }
  if (result.voltageRatingVolt && result.stressState === 'burned') {
    ratio = Math.max(ratio, Math.abs(result.voltageDrop) / result.voltageRatingVolt);
  }
  if (result.stressState === 'warning') ratio = Math.max(ratio, 0.85);
  if (result.stressState === 'overcurrent') ratio = Math.max(ratio, 1.05);
  if (result.stressState === 'burned') ratio = Math.max(ratio, profile.destructiveLoadRatio);
  return Math.min(20, ratio);
}

/**
 * First-order lumped thermal model. It uses the component's already calculated
 * electrical utilisation and integrates in model time, never wall-clock/FPS.
 */
export function advanceThermalState(
  profile: ThermalProfile,
  result: ComponentResult,
  previousTemperatureCelsius: number,
  previousAccumulatedDamage: number,
  stepSeconds: number,
): ThermalObservation {
  if (profile.caseKelvinPerWatt !== undefined)
    return batteryHeating(profile, result, previousTemperatureCelsius, stepSeconds);
  return advanceAtLoad(
    profile,
    electricalLoadRatio(result, profile),
    previousTemperatureCelsius,
    previousAccumulatedDamage,
    stepSeconds,
  );
}

/** Bound damage and heating even if the solver were to report an arbitrarily
 * large overload. Both rates saturate in this model. Batteries use a different law. */
export function thermalFailureExcluded(
  profile: ThermalProfile,
  epoch: Pick<ThermalObservation, 'temperatureCelsius' | 'accumulatedDamage'>,
  seconds: number,
): boolean {
  if (
    profile.caseKelvinPerWatt !== undefined ||
    !(seconds >= 0) ||
    epoch.temperatureCelsius >= profile.failureTemperatureCelsius ||
    epoch.accumulatedDamage >= 1
  )
    return false;
  const bound = advanceAtLoad(
    profile,
    Number.MAX_VALUE,
    epoch.temperatureCelsius,
    epoch.accumulatedDamage,
    seconds,
  );
  return (
    bound.temperatureCelsius < profile.failureTemperatureCelsius && bound.accumulatedDamage < 1
  );
}

/** Compile only a fixed electrical load. Each physical step still integrates
 * its own duration, initial temperature, recovery and failure threshold. */
export function prepareThermalAdvance(profile: ThermalProfile, result: ComponentResult) {
  if (profile.caseKelvinPerWatt !== undefined)
    return (temperature: number, _damage: number, seconds: number) =>
      batteryHeating(profile, result, temperature, seconds);
  const ratio = electricalLoadRatio(result, profile);
  const rates = thermalRates(profile, ratio);
  return (temperature: number, damage: number, seconds: number) =>
    advanceAtLoad(profile, ratio, temperature, damage, seconds, rates);
}

function thermalRates(profile: ThermalProfile, loadRatio: number) {
  // Once the declared destructive load has been reached, a still larger
  // electrical ratio must not compress several seconds of physical damage
  // into a single render frame. The profile owns the failure time; the raw
  // ratio remains available to the inspector as `loadRatio`.
  const boundedThermalLoadRatio = Math.min(loadRatio, profile.destructiveLoadRatio);
  const targetTemperature =
    profile.ambientCelsius +
    profile.ratedTemperatureRiseCelsius *
      Math.pow(boundedThermalLoadRatio, profile.temperatureLoadExponent);
  const overloadFraction = Math.min(
    1,
    Math.max(0, (loadRatio - 1) / Math.max(0.001, profile.destructiveLoadRatio - 1)),
  );
  const damageRate =
    (overloadFraction * overloadFraction) / profile.failureDelayAtDestructiveSeconds;
  const recoveryRate = loadRatio <= 1 ? 0.02 : 0;
  return { targetTemperature, damagePerSecond: damageRate - recoveryRate };
}

function advanceAtLoad(
  profile: ThermalProfile,
  loadRatio: number,
  previousTemperatureCelsius: number,
  previousAccumulatedDamage: number,
  stepSeconds: number,
  rates = thermalRates(profile, loadRatio),
): ThermalObservation {
  const { targetTemperature, damagePerSecond } = rates;
  const decay = Math.exp(-stepSeconds / profile.thermalTimeConstantSeconds);
  const temperatureCelsius =
    targetTemperature + (previousTemperatureCelsius - targetTemperature) * decay;
  const accumulatedDamage = Math.max(0, previousAccumulatedDamage + stepSeconds * damagePerSecond);
  const failed = accumulatedDamage >= 1 || temperatureCelsius >= profile.failureTemperatureCelsius;
  const state = failed
    ? 'failed'
    : temperatureCelsius >= profile.overheatTemperatureCelsius || accumulatedDamage >= 0.35
      ? 'overheated'
      : temperatureCelsius >= profile.warningTemperatureCelsius || loadRatio > 1
        ? 'warning'
        : 'normal';
  return {
    temperatureCelsius,
    accumulatedDamage,
    loadRatio,
    failed,
    state,
  };
}
