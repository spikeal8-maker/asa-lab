import {
  STUDIO_MOTION_RPM,
  studioMotorResponse,
  stallTorque,
  rollingTorque,
} from './studio-motor.js';
import { ROBOTICS_FIELD_SURFACES, type RoboticsWorldV3Document } from './world-document.js';

export type StudioChassis = 'user' | 'round' | 'ev3';
export interface WheelSample {
  rpm: number;
  turns: number;
  torqueNm: number;
  powerW: number;
  slipping: boolean;
  workJ: number;
  brakingJ?: number;
  slipLossJ?: number;
  rollingLossJ?: number;
  heatRatio?: number;
  utilization: number;
  derated: boolean;
  stalled: boolean;
  contact?: boolean;
  loadN?: number;
  forceN?: number;
  tractionN?: number;
  slipMetersPerSecond?: number;
}
export interface DriveSample {
  left: WheelSample;
  right: WheelSample;
  axles?: readonly { offsetMeters: number; left: WheelSample; right: WheelSample }[];
  lift?: {
    degrees: number;
    target: number;
    loadKg: number;
    torqueNm: number;
    blocked: boolean;
    carried?: string;
  };
}

// EV3 User Guide, p. 13. Use the low end of the published free-speed range.
// https://assets.education.lego.com/v3/assets/blt293eea581807678a/bltc5b2d4e8f6b6ccdc/5f8806d2f6a0a50f825b03da/ev3_user_guide_us.pdf
// TT and N20 torque limits are estimates for the teaching builds. The project
// can restrict force further. No electrical current is inferred from torque.
const profiles = {
  ev3: { rpm: STUDIO_MOTION_RPM.ev3, stallNm: stallTorque('ev3') },
  round: { rpm: 140, stallNm: 0.065 },
  user: { rpm: 170, stallNm: 0.09 },
};
const clamp = (x: number, limit: number) => Math.max(-limit, Math.min(limit, x));
export function createStudioAxle(
  model: StudioChassis,
  world: RoboticsWorldV3Document,
  wheelInertia?: number,
  side = 0,
  supply?: number,
  massPerMotor = world.physics.robotMassKg / 2,
) {
  const powered = supply !== undefined && model !== 'ev3';
  const rpm = powered ? STUDIO_MOTION_RPM[model] : profiles[model].rpm;
  const stallNm = powered ? stallTorque(model) : profiles[model].stallNm;
  const radius = world.robot.wheelRadiusMeters;
  const ideal = world.physics.driveMode === 'ideal';
  // The measured-RPM Arduino path already receives the electrical model's
  // loaded shaft speed. Apply the Studio tyre model only to power commands.
  const resistance =
    !ideal && (powered || model === 'ev3')
      ? ROBOTICS_FIELD_SURFACES.find((road) => road.id === world.field.surface)!
          .resistanceMultiplier
      : 0;
  const response = powered
    ? studioMotorResponse(supply, massPerMotor, radius, stallNm, ideal)
    : undefined;
  const factor = ideal ? 1 : 1 + (Math.sign(side) * (world.physics.driveMismatch ?? 0)) / 200;
  const free = ((rpm * Math.PI) / 30) * factor;
  const coldLimit = Math.min(stallNm, world.physics.maxWheelForceNewton * radius);
  // Effective inertia referred to a single wheel, including the reduction gear.
  const inertia =
    wheelInertia && wheelInertia > 0
      ? wheelInertia + 0.025 * radius * radius
      : 0.035 * radius * radius;
  let omega = 0,
    turns = 0,
    torque = 0,
    slipping = false,
    workJ = 0,
    previousOmega = 0,
    brakingJ = 0,
    slipLossJ = 0,
    rollingLossJ = 0,
    rolling = 0,
    transmittedN = 0,
    startSpeed = 0,
    heat = 0,
    stalledFor = 0,
    maxTorque = coldLimit;
  // Lumped winding estimate. Torque is proportional to current, so use
  // squared normalized torque as the heat source. Time constants (seconds)
  // describe teaching kits and have not been calibrated on a bench.
  const cooling = model === 'ev3' ? 40 : model === 'round' ? 18 : 26;
  const continuous = 0.32;
  return {
    force(
      target: number,
      contactSpeed: number,
      traction: number,
      seconds: number,
      supportedN = massPerMotor * 9.81,
    ) {
      // DC motor, speed-proportional back EMF and saturating torque. Solve
      // the wheel/contact impulse implicitly to keep light wheels stable.
      // Fold back the torque limit on sustained overload. Accumulate heat
      // only on the solver clock, independently of rendering and playback.
      previousOmega = omega;
      startSpeed = contactSpeed;
      maxTorque = Math.min(coldLimit, stallNm / Math.max(1, heat));
      const slope = stallNm / free;
      const requestedOmega = clamp((target / radius) * factor, free);
      const desired = response ? free * response(requestedOmega / free, seconds) : requestedOmega;
      // An ideal velocity source has no rotor lag, droop or thermal foldback.
      // Grounded contact and finite friction still constrain the chassis.
      if (ideal) {
        const effective = massPerMotor;
        const requested = ((desired * radius - contactSpeed) * effective) / Math.max(0.02, seconds);
        const transmitted = clamp(requested, traction);
        slipping = Math.abs(requested) > traction + 1e-8;
        omega = desired;
        torque = transmitted * radius;
        transmittedN = transmitted;
        return transmitted;
      }
      const hub = contactSpeed / radius;
      const available = clamp(slope * (desired - hub), maxTorque);
      // Oppose rolling at the contact patch. A static wheel and a free
      // rotor off the ground have no rolling loss.
      rolling = rollingTorque(supportedN, radius, resistance, contactSpeed);
      const applied = available + (inertia * (omega - hub)) / seconds;
      const force = (applied - rolling) / radius;
      const transmitted = clamp(force, traction);
      slipping = Math.abs(force) > traction + 1e-8;
      transmittedN = transmitted;
      if (slipping) {
        // Integrate I*w' = clamp(k*(target-w)) - load. On reversal,
        // current limiting gives constant acceleration before the motor
        // returns to the linear part of its torque/speed characteristic.
        const initial = slope * (desired - omega);
        const loadAtHub = transmitted * radius;
        // Count only the part that rolls. Spinning in place, sliding with
        // locked wheels and reversing against the ground are pure slip.
        const rimSpeed = omega * radius;
        const rollSpeed =
          rimSpeed * contactSpeed > 0
            ? Math.sign(rimSpeed) * Math.min(Math.abs(contactSpeed), Math.abs(rimSpeed))
            : 0;
        rolling = clamp(
          rollingTorque(supportedN, radius, resistance, rollSpeed),
          traction * radius,
        );
        const load = loadAtHub + rolling;
        let time = seconds;
        if (Math.abs(initial) > maxTorque) {
          const limited = clamp(initial, maxTorque);
          const acceleration = (limited - load) / inertia;
          const crossing = (initial - limited) / (slope * acceleration);
          const t = crossing > 0 ? Math.min(time, crossing) : time;
          omega += acceleration * t;
          time -= t;
        }
        if (time > 0) {
          const equilibrium = desired - load / slope;
          omega += (equilibrium - omega) * -Math.expm1((-slope * time) / inertia);
        }
        // Time-averaged torque gives exactly the change of shaft momentum.
        torque = clamp(load + (inertia * (omega - previousOmega)) / seconds, maxTorque);
      } else {
        torque = available;
        omega = hub;
      }
      const rms = torque / (continuous * stallNm);
      heat += (rms * rms - heat) * -Math.expm1(-seconds / cooling);
      stalledFor =
        Math.abs(desired) > free * 0.08 &&
        Math.abs(omega) < free * 0.02 &&
        Math.abs(torque) > 0.05 * coldLimit
          ? stalledFor + seconds
          : 0;
      return transmitted;
    },
    observe(speed: number, seconds: number) {
      if (!ideal && !slipping) omega = speed / radius;
      if (Math.abs(omega) < 1e-6) omega = 0;
      const angle = (previousOmega + omega) * 0.5 * seconds;
      const work = torque * angle;
      workJ += work;
      rollingLossJ += Math.max(0, rolling * angle);
      brakingJ += Math.max(0, -work);
      if (slipping)
        slipLossJ += Math.max(
          0,
          transmittedN * (radius * angle - (startSpeed + speed) * 0.5 * seconds),
        );
      turns += angle / (2 * Math.PI);
      return {
        rpm: (omega * 30) / Math.PI,
        turns,
        torqueNm: torque,
        powerW: torque * omega,
        workJ,
        brakingJ,
        slipLossJ,
        ...(resistance ? { rollingLossJ } : {}),
        heatRatio: heat,
        utilization: Math.abs(torque) / stallNm,
        derated: maxTorque < coldLimit,
        stalled: stalledFor >= 0.15,
        slipping,
      };
    },
  };
}

export const EV3_PARK = 105;
// Side view of the 45544 fork, in metres relative to the axle centre.
// A 64 x 32 mm bent lever rotates on a 1:1 pair of knob wheels.
export function forkHeight(degrees: number) {
  const theta = (degrees * Math.PI) / 180;
  return 0.064 * Math.sin(theta) + 0.032 * (1 - Math.cos(theta));
}
export function stepFork(angle: number, target: number, mass: number, seconds: number) {
  const theta = (angle * Math.PI) / 180;
  const lever = 0.064 * Math.cos(theta) + 0.032 * Math.sin(theta);
  const loadNm = 9.81 * (mass + 0.022) * lever;
  const direction = Math.sign(target - angle);
  const stall = 0.12;
  // Gravity assists descent. Limit speed to 240 rpm, and slow the
  // position controller on approach. Overload can back-drive the lift.
  const free = 240 * 6;
  const speed = clamp(direction * Math.min(free, Math.abs(target - angle) * 25), free);
  const holding = clamp(loadNm, stall);
  const rate = clamp(speed + ((holding - loadNm) * free) / stall, free);
  const allowed = free * Math.max(0, 1 - Math.abs(holding) / stall);
  const actual =
    direction * loadNm > 0
      ? direction * Math.min(Math.abs(speed), allowed) + ((holding - loadNm) * free) / stall
      : rate;
  const degrees = Math.max(0, Math.min(EV3_PARK, angle + clamp(actual, free) * seconds));
  return {
    degrees: Math.abs(target - degrees) < 0.05 ? target : degrees,
    torqueNm: holding,
    // The torque curve approaches stall asymptotically. Report a stall if
    // another half-second of motion would be smaller than our 0.05° tolerance.
    blocked: direction >= 0 && (loadNm >= stall || (target - degrees > 0.05 && allowed < 0.1)),
  };
}
