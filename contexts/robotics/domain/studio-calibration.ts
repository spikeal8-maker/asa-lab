import type { StudioAssemblyDocument } from './studio-assembly.js';
import type {
  CalibratedMotor,
  MotorCalibration,
  SurfaceTuning,
  RoboticsFieldSurface,
  RoboticsPhysicsParameters,
} from './world-document.js';
import { fieldSurface } from './world-document.js';
import { nominalMotor } from './studio-motor.js';

// A calibration travels with its own chassis, including in an exported rover.
// Absence is the pre-calibration project model. Never migrate its timings silently.
export interface StudioDriveCalibration {
  readonly motor: 'kit' | 'studio' | MotorCalibration;
  readonly forceLimitN?: number;
  /** Older projects specify one stiffness for every surface. */
  readonly radialNPerMm?: number;
  readonly surfaces?: Partial<
    Record<
      RoboticsFieldSurface,
      {
        readonly grip?: number;
        readonly rolling?: number;
        /** Effective stiffness of one tyre and the selected surface in series. */
        readonly radialNPerMm?: number;
      }
    >
  >;
}
export interface DrivePoint extends MotorCalibration {
  readonly legacy?: boolean;
  readonly voltage: number;
  readonly forceLimitN?: number;
  readonly grip: number;
  readonly rolling: number;
  readonly radialNPerMm: number;
}
export const kitName = {
  user: 'Adafruit 3777 · TT',
  round: 'SparkFun ROB-12125 · N20',
  ev3: 'LEGO EV3 Large',
};
// References and measurement conditions in STUDIO_FIELD_PARITY.md.
// Published stall estimates refer to the output shaft, not wheel force.
const kgCm = 98.0665,
  ozIn = 0.028349523125 * 9.80665 * 0.0254 * 1000;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export function kitMotor(model: CalibratedMotor, volts = 6): MotorCalibration {
  if (model === 'ev3') return { freeRpm: 160, stallMilliNm: 400 };
  if (model === 'user') {
    // 3777's 200 rpm is a minimum rating. These are Adafruit's unloaded samples.
    const v = Math.max(0, Math.min(volts, 6));
    return {
      freeRpm:
        v < 3 ? 40 * v : v < 4.5 ? lerp(120, 185, (v - 3) / 1.5) : lerp(185, 250, (v - 4.5) / 1.5),
      stallMilliNm: (0.8 * kgCm * v) / 6,
    };
  }
  const v = Math.max(0, Math.min(volts, 12));
  return v < 6
    ? { freeRpm: (140 * v) / 6, stallMilliNm: (12 * ozIn * v) / 6 }
    : { freeRpm: lerp(140, 270, (v - 6) / 6), stallMilliNm: lerp(12, 25, (v - 6) / 6) * ozIn };
}
export function assemblyCalibration(a: StudioAssemblyDocument, model: CalibratedMotor) {
  return model === 'ev3' ? a.ev3Calibration : a.rovers?.[model]?.calibration;
}
export function tyrePoint(
  model: CalibratedMotor,
  surface: RoboticsFieldSurface,
  physics: RoboticsPhysicsParameters,
  profile?: StudioDriveCalibration,
  tuning?: SurfaceTuning,
) {
  const road = fieldSurface(surface, tuning);
  // Hurbain, 56 x 28 ZR Street: drawbar pull / weight during wheelspin.
  // This is a one-coefficient Coulomb approximation, not measured breakaway.
  const measured = profile?.motor === 'kit' && model === 'ev3';
  const fallback = measured
    ? { wood: 0.84, smooth: 0.72, carpet: 0.94 }[surface] * road.gripRatio
    : physics.tireFrictionCoefficient * road.gripMultiplier;
  // A stiffness measurement alone must not freeze the other estimates.
  const saved = profile?.surfaces?.[surface];
  return {
    grip: saved?.grip ?? fallback,
    rolling: saved?.rolling ?? 0.025 * road.resistanceMultiplier,
  };
}
// Freeze the operating point once per run. PWM and wheel loads are still
// integrated every substep. Voltage here is full bridge duty at the shaft model.
export function drivePoint(
  model: CalibratedMotor,
  profile: StudioDriveCalibration | undefined,
  physics: RoboticsPhysicsParameters,
  surface: RoboticsFieldSurface,
  supply: number,
  tuning?: SurfaceTuning,
): DrivePoint | undefined {
  if (
    !profile ||
    physics.driveMode === 'ideal' ||
    (profile.motor === 'studio' &&
      !profile.surfaces &&
      !profile.radialNPerMm &&
      profile.forceLimitN === undefined)
  )
    return;
  const voltage =
    model === 'ev3' ? 9 : Math.max(0, Math.min(supply - 1.6, model === 'round' ? 12 : 6));
  const spec =
    profile.motor === 'kit'
      ? kitMotor(model, voltage)
      : profile.motor === 'studio'
        ? (physics.motors?.[model] ?? nominalMotor(model))
        : profile.motor;
  const scale =
    profile.motor === 'kit' || profile.motor === 'studio' || model === 'ev3' ? 1 : voltage / 6;
  return {
    voltage,
    legacy: profile.motor === 'studio',
    freeRpm: spec.freeRpm * scale,
    stallMilliNm: spec.stallMilliNm * scale,
    ...tyrePoint(model, surface, physics, profile, tuning),
    ...(profile.forceLimitN !== undefined
      ? { forceLimitN: profile.forceLimitN }
      : profile.motor === 'studio'
        ? { forceLimitN: physics.maxWheelForceNewton }
        : {}),
    radialNPerMm: profile.surfaces?.[surface]?.radialNPerMm ?? profile.radialNPerMm ?? 18,
  };
}
