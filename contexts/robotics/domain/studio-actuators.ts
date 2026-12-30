import type { DrivePoint } from './studio-calibration.js';
import {
  STUDIO_DEAD_ZONE,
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
  gearLossJ?: number;
  heatRatio?: number;
  utilization: number;
  derated: boolean;
  stalled: boolean;
  contact?: boolean;
  loadN?: number;
  forceN?: number;
  tractionN?: number;
  slipMetersPerSecond?: number;
  compressionMeters?: number;
  lateralForceN?: number;
  lateralSliding?: boolean;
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
  point?: DrivePoint,
) {
  const powered = supply !== undefined && model !== 'ev3';
  const ideal = world.physics.driveMode === 'ideal';
  const operating = !ideal && (powered || model === 'ev3') ? point : undefined;
  const calibration =
    !ideal && (powered || model === 'ev3')
      ? (operating ?? world.physics.motors?.[model])
      : undefined;
  const commandRpm = powered ? STUDIO_MOTION_RPM[model] : profiles[model].rpm;
  // A missing supply leaves a passive shaft. Keep the denominator finite.
  const rpm = calibration?.freeRpm || commandRpm;
  const stallNm = calibration
    ? calibration.stallMilliNm / 1000
    : powered
      ? stallTorque(model)
      : profiles[model].stallNm;
  const radius = world.robot.wheelRadiusMeters;
  // The measured-RPM Arduino path already receives the electrical model's
  // loaded shaft speed. Apply the Studio tyre model only to power commands.
  const resistance = operating
    ? operating.rolling / 0.025
    : !ideal && (powered || model === 'ev3')
      ? ROBOTICS_FIELD_SURFACES.find((road) => road.id === world.field.surface)!
          .resistanceMultiplier
      : 0;
  const createResponse = () =>
    powered
      ? studioMotorResponse(
          supply,
          massPerMotor,
          radius,
          stallNm,
          ideal,
          !!operating && !operating.legacy,
        )
      : undefined;
  let response = createResponse();
  const factor = ideal ? 1 : 1 + (Math.sign(side) * (world.physics.driveMismatch ?? 0)) / 200;
  const commandScale = factor * (rpm / commandRpm);
  const free = ((rpm * Math.PI) / 30) * factor;
  const shaftCap = operating ? operating.forceLimitN : world.physics.maxWheelForceNewton;
  const coldLimit = shaftCap === undefined ? stallNm : Math.min(stallNm, shaftCap * radius);
  // Effective inertia referred to a single wheel, including the reduction gear.
  const inertia =
    wheelInertia && wheelInertia > 0
      ? wheelInertia + 0.025 * radius * radius
      : 0.035 * radius * radius;
  const canCoast = world.physics.stopMode === 'coast' && (powered || model === 'ev3') && !ideal;
  const freeSpinSeconds = 1;
  const wheelMass = inertia / radius ** 2;
  const coupleRotor = !!operating && !operating.legacy;
  const reducedMass = (massPerMotor * wheelMass) / (massPerMotor + wheelMass);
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
    maxTorque = coldLimit,
    coasting = false,
    unloaded = false,
    externalAcceleration = 0,
    gearDrag = 0,
    gearLossJ = 0,
    holdN = 0,
    stoppedFor = 0.1;
  // Lumped winding estimate. Torque is proportional to current, so use
  // squared normalized torque as the heat source. Time constants (seconds)
  // describe teaching kits and have not been calibrated on a bench.
  const cooling = model === 'ev3' ? 40 : model === 'round' ? 18 : 26;
  const continuous = 0.32;
  function patchTorque(contactSpeed: number, supportedN: number, traction: number) {
    // Count only the part that rolls. Spinning in place, sliding with
    // locked wheels and reversing against the ground are pure slip.
    const rimSpeed = omega * radius;
    const rollSpeed =
      rimSpeed * contactSpeed > 0
        ? Math.sign(rimSpeed) * Math.min(Math.abs(contactSpeed), Math.abs(rimSpeed))
        : 0;
    return clamp(rollingTorque(supportedN, radius, resistance, rollSpeed), traction * radius);
  }
  return {
    stop() {
      // An operator stop differs from a zero PWM command. Leave encoder
      // counts, heat and cumulative work intact, but discard transient torque.
      omega = previousOmega = torque = rolling = transmittedN = startSpeed = 0;
      stalledFor = externalAcceleration = gearDrag = holdN = 0;
      stoppedFor = 0.1;
      slipping = coasting = unloaded = false;
      response = createResponse();
    },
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
      const motorSlope = stallNm / free;
      const requestedOmega = clamp((target / radius) * commandScale, free);
      const desired = response ? free * response(requestedOmega / free, seconds) : requestedOmega;
      const neutral =
        target === 0 ||
        desired === 0 ||
        (powered && !ideal && Math.abs(requestedOmega / free) <= STUDIO_DEAD_ZONE);
      coasting = (canCoast && neutral) || !stallNm;
      unloaded = coasting && traction <= 0;
      gearDrag = 0;
      if (coasting) {
        // Open bridge. Mechanical bearing and gear losses remain even
        // in air. Estimate a one-second decay time for an unloaded shaft.
        torque = 0;
        gearDrag = (inertia * omega * -Math.expm1(-seconds / freeSpinSeconds)) / seconds;
        rolling = patchTorque(contactSpeed, supportedN, traction);
        // Equalise rim and patch velocity with an impulse between the
        // reflected rotor mass I/R² and the supported chassis mass. Allow
        // gravity or an external push to accelerate the shaft via friction.
        const drag = (rolling + gearDrag) / radius;
        const force =
          reducedMass *
          ((omega * radius - contactSpeed) / seconds - externalAcceleration - drag / wheelMass);
        slipping = supportedN > 0 && Math.abs(force) > traction + 1e-8;
        transmittedN = clamp(force, traction);
        omega -= ((transmittedN + drag) * radius * seconds) / inertia;
        heat *= Math.exp(-seconds / cooling);
        stalledFor = 0;
        return transmittedN;
      }
      // Model a stopped gearbox as a torsion spring at the output shaft.
      // Refer displacement and stiffness to the tyre rim. A released or
      // airborne drive carries no preload into its next contact.
      // After a drive command, let the rotor coast below 5 mm/s
      // or allow two nominal braking time constants before holding.
      stoppedFor = neutral ? Math.min(0.1, stoppedFor + seconds) : 0;
      const holding =
        world.physicsProfile === 'rigid-body-3d-v1' &&
        neutral &&
        traction > 0 &&
        (holdN !== 0 ||
          Math.abs(omega * radius) < 0.005 ||
          (stoppedFor >= 0.1 && Math.abs(desired * radius) < 0.001));
      // Estimated 2.5 kN/m, softened for light wheels so the contact
      // frequency remains below 100 rad/s for a fixed solver step.
      const stiffness = Math.min(2500, massPerMotor * 100 ** 2);
      const travel = (ideal ? contactSpeed : omega * radius) * seconds;
      const limit = maxTorque / radius;
      holdN = holding ? clamp(holdN - stiffness * travel, limit) : 0;
      // An ideal velocity source has no rotor lag, droop or thermal foldback.
      // Grounded contact and finite friction still constrain the chassis.
      if (ideal) {
        const effective = massPerMotor;
        const drive = ((desired * radius - contactSpeed) * effective) / Math.max(0.02, seconds);
        const requested = holding ? clamp(drive + holdN, limit) : drive;
        const transmitted = clamp(requested, traction);
        slipping = Math.abs(requested) > traction + 1e-8;
        omega = desired;
        torque = transmitted * radius;
        transmittedN = transmitted;
        return transmitted;
      }
      const hub = contactSpeed / radius;
      // Include near-critical brake damping in the same implicit slope
      // as back EMF, including when a locked wheel slides downhill.
      const damping = holding ? 1.4 * Math.sqrt(stiffness * massPerMotor) : 0;
      const slope = motorSlope + damping * radius ** 2;
      const setpoint = holding ? (motorSlope * desired + holdN * radius) / slope : desired;
      // A stiff calibrated drive can change hub speed by more than
      // the entire velocity error in one step. Limit the torque update
      // to that impulse, preserving the steady torque-speed curve.
      const ratio = Math.max(1, (slope * seconds) / (massPerMotor * radius ** 2));
      const available = clamp((slope * (setpoint - hub) + (ratio - 1) * torque) / ratio, maxTorque);
      // Oppose rolling at the contact patch. A static wheel and a free
      // rotor off the ground have no rolling loss.
      rolling = rollingTorque(supportedN, radius, resistance, contactSpeed);
      const applied = available + (inertia * (omega - hub)) / seconds;
      // With static grip the motor must accelerate both the chassis and
      // I/R² at the rim. Deduct the rotor impulse before the traction test.
      // A curb, slope or other wheels can also accelerate the hub.
      const driveForce = (applied - rolling) / radius;
      const force = coupleRotor
        ? (driveForce - wheelMass * externalAcceleration) * (reducedMass / wheelMass)
        : driveForce;
      const transmitted = clamp(force, traction);
      slipping = Math.abs(force) > traction + 1e-8;
      transmittedN = transmitted;
      if (slipping) {
        // Integrate I*w' = clamp(k*(target-w)) - load. On reversal,
        // current limiting gives constant acceleration before the motor
        // returns to the linear part of its torque/speed characteristic.
        const initial = slope * (setpoint - omega);
        const loadAtHub = transmitted * radius;
        rolling = patchTorque(contactSpeed, supportedN, traction);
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
          const equilibrium = setpoint - load / slope;
          omega += (equilibrium - omega) * -Math.expm1((-slope * time) / inertia);
        }
        // Time-averaged torque gives exactly the change of shaft momentum.
        torque = clamp(load + (inertia * (omega - previousOmega)) / seconds, maxTorque);
      } else {
        torque = available;
        omega = hub;
      }
      const rms = stallNm > 0 ? torque / (continuous * stallNm) : 0;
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
      // Remove the previous wheel reaction to estimate the local external
      // acceleration. An absent or sliding contact has no rolling constraint.
      externalAcceleration =
        seconds > 0 && (coasting || coupleRotor) && !slipping && !unloaded
          ? (speed - startSpeed) / seconds - transmittedN / massPerMotor
          : 0;
      if (!ideal && !slipping && !unloaded) omega = speed / radius;
      if (Math.abs(omega) < 1e-6) omega = 0;
      const angle = (previousOmega + omega) * 0.5 * seconds;
      const work = torque * angle;
      workJ += work;
      rollingLossJ += Math.max(0, rolling * angle);
      gearLossJ += Math.max(0, gearDrag * angle);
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
        ...(canCoast ? { gearLossJ } : {}),
        heatRatio: heat,
        utilization: stallNm > 0 ? Math.abs(torque) / stallNm : 0,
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
