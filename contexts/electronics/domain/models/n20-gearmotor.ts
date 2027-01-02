import type { BrushedMotorAssemblyProfile } from './motor-assembly-registry.js';
import type { MotorNumericParameter, MotorProfileSource } from './brushed-motor-profiles.js';

export const N20_SOURCE: MotorProfileSource = {
  id: 'sparkfun-12125-datasheet',
  title: 'SparkFun ROB-12125 Micro Gearmotor · 270 RPM (6–12 V)',
  url: 'https://media.digikey.com/pdf/Data%20Sheets/Sparkfun%20PDFs/ROB-12125_Web.pdf',
  accessedOn: '2027-01-02',
  kind: 'vendor_datasheet',
};

const sourceId = N20_SOURCE.id;
const assumptions = 'asa-math-5a-educational-assumptions-v1';
const vendor = (value: number, unit: string): MotorNumericParameter => ({
  value,
  unit,
  basis: 'vendor_reported',
  sourceIds: [sourceId],
});
const assumed = (value: number, unit: string): MotorNumericParameter => ({
  value,
  unit,
  basis: 'educational_assumption',
  sourceIds: [assumptions],
});
const derived = (
  value: number,
  unit: string,
  formula: string,
  sourceIds = [sourceId, assumptions],
): MotorNumericParameter => ({
  value,
  unit,
  basis: 'derived_from_vendor_reference',
  sourceIds,
  formula,
});

// One winding resistance cannot fit both published stall currents. Use the
// point nearest the 2S battery through the L298N and retain both measurements.
const fit = {
  sourceId,
  voltageVolt: 6,
  noLoadSpeedRpm: 140,
  noLoadCurrentAmp: 0.04,
  stallCurrentAmp: 0.36,
  outputStallTorqueNewtonMeter: 0.08473862177071251,
};
const upper = {
  sourceId,
  voltageVolt: 12,
  noLoadSpeedRpm: 270,
  noLoadCurrentAmp: 0.08,
  stallCurrentAmp: 1.6,
  outputStallTorqueNewtonMeter: 0.17653879535565106,
};
const gearRatio = 100;
const resistance = fit.voltageVolt / fit.stallCurrentAmp;
const omega = (fit.noLoadSpeedRpm * gearRatio * 2 * Math.PI) / 60;
const ke = (fit.voltageVolt - fit.noLoadCurrentAmp * resistance) / omega;
const kt = ke;

export const N20_PROFILE: BrushedMotorAssemblyProfile = {
  profileId: 'sparkfun-12125-n20-100to1',
  profileVersion: 1,
  componentTypeId: 'gearmotor',
  displayName: 'SparkFun ROB-12125 · N20 1:100 · 6–12 V',
  activation: 'math_5b_required',
  selectionStatus: 'selectable_reference',
  operatingVoltageMin: vendor(fit.voltageVolt, 'V'),
  operatingVoltageMax: vendor(upper.voltageVolt, 'V'),
  fitReferenceVoltageVolt: fit.voltageVolt,
  referencePoints: [fit, upper],
  armatureResistanceOhm: derived(resistance, 'Ohm', 'R = V / I_stall', [sourceId]),
  armatureInductanceHenry: assumed(0.000_35, 'H'),
  backEmfVoltSecondPerRadian: derived(ke, 'V*s/rad', 'Ke = (V - I0*R) / omega_motor'),
  torqueNewtonMeterPerAmpere: derived(kt, 'N*m/A', 'Kt = Ke in coherent SI units'),
  rotorInertiaKgMeterSquared: assumed(0.000_000_01, 'kg*m^2'),
  viscousFrictionNewtonMeterSecondPerRadian: derived(
    (kt * fit.noLoadCurrentAmp) / omega,
    'N*m*s/rad',
    'b = Kt*I0 / omega_motor',
  ),
  thermalCapacitanceJoulePerCelsius: assumed(5, 'J/C'),
  thermalResistanceCelsiusPerWatt: assumed(14, 'C/W'),
  warningTemperatureCelsius: assumed(90, 'C'),
  failureTemperatureCelsius: assumed(150, 'C'),
  transmission: {
    gearRatio: vendor(gearRatio, 'ratio'),
    material: 'metal',
    efficiencyLowerBound: assumed(0.45, 'ratio'),
    efficiencyUpperBound: assumed(0.75, 'ratio'),
  },
};
