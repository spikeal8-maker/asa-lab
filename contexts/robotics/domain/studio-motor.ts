import type { CalibratedMotor, MotorCalibration } from './world-document.js';
// Studio v29, drive model on/cK. These are teaching-kit parameters,
// not bench measurements. Shared with the controller and example generator.
export const STUDIO_DEAD_ZONE = 0.07;
export const STUDIO_MOTION_RPM = { ev3: 160, round: 140, user: 200 } as const;

export const stallTorque = (model: 'round' | 'user' | 'ev3') =>
  model === 'ev3' ? 0.4 : model === 'round' ? 0.035 : 0.1;

export function nominalMotor(model: CalibratedMotor): MotorCalibration {
  return { freeRpm: STUDIO_MOTION_RPM[model], stallMilliNm: stallTorque(model) * 1000 };
}

// The Studio tyre estimate is 2.5% of supported weight on wood.
// Keep the controller's feed-forward and the ground model in the same units.
export function rollingTorque(normalN: number, radius: number, resistance: number, speed: number) {
  // A smooth transition to rolling avoids a dry-friction sign flip at rest.
  // 0.07 m/s is an estimated transition speed, common to all teaching tyres.
  return 0.025 * normalN * radius * resistance * Math.tanh(speed / 0.07);
}

// For the editable EV3 example on the stock field only. Solve the steady
// torque balance instead of silently adjusting a running program.
export function ev3LoadedRpm(power: number, radius: number, massKg: number) {
  const rpm = STUDIO_MOTION_RPM.ev3;
  const unloaded = (rpm * power) / 100;
  let speed = unloaded;
  for (let i = 0; i < 5; i++) {
    const loss = rollingTorque((massKg * 9.81) / 2, radius, 1, (speed * Math.PI * radius) / 30);
    speed = unloaded - (rpm * loss) / stallTorque('ev3');
  }
  return speed;
}

// The encoder controller requests angular velocity, whereas drive()/wheels()
// set power directly. Compensate only for velocity regulation and still
// respect the chosen power limit. No boost is applied to an open-loop drive.
export function studioPowerForSpeed(
  model: 'round' | 'user' | 'ev3',
  supply: number,
  massPerMotor: number,
  radius: number,
  ideal: boolean,
  resistance: number,
  profile?: MotorCalibration,
  atOperatingVoltage = false,
) {
  const voltageRatio = atOperatingVoltage ? 1 : motorVoltage(supply);
  // Commands are encoded in nominal RPM even on a custom gearbox. Physical
  // speed feedback and the torque curve use the measured shaft instead.
  const rpm = STUDIO_MOTION_RPM[model];
  const motor = !ideal && profile ? profile : nominalMotor(model);
  const stall = motor.stallMilliNm / 1000;
  return (speed: number, limit: number, loadNm = 0) => {
    if (!speed || !stall || !motor.freeRpm) return 0;
    const ratio = Math.abs(speed) / motor.freeRpm;
    const rollingLoad =
      rollingTorque(
        massPerMotor * 9.81,
        radius,
        resistance,
        (Math.abs(speed) * Math.PI * radius) / 30,
      ) / stall;
    // Measured shaft torque includes rolling resistance. Use only its
    // excess, referred to one motor. Never add road resistance twice.
    const extra = Math.max(0, (Math.sign(speed) * loadNm) / stall - rollingLoad);
    const power =
      model === 'ev3'
        ? ratio + (ideal ? 0 : rollingLoad + extra)
        : ideal
          ? ratio / 0.55
          : voltageRatio
            ? STUDIO_DEAD_ZONE +
              ((1 - STUDIO_DEAD_ZONE) * (ratio + rollingLoad + extra)) / voltageRatio
            : 0;
    return Math.sign(speed) * Math.min(limit, power * rpm);
  };
}
function motorVoltage(supply: number) {
  // TT and N20 both have a 6 V rating and the L298N bridge in these builds.
  return Math.min(1.6, Math.max(0, (supply - 1.6) / 6));
}

export function studioMotorResponse(
  supply: number,
  massPerMotor: number,
  radius: number,
  stallNm: number,
  ideal: boolean,
  atOperatingVoltage = false,
) {
  // The calibrated point already contains the full-duty voltage drop.
  const voltageRatio = atOperatingVoltage ? 1 : motorVoltage(supply);
  if (!stallNm) return () => 0;
  const inertiaRatio = (massPerMotor * 9.81 * 0.025 * radius) / stallNm;
  let speed = 0;
  return (command: number, seconds: number) => {
    if (ideal) return command * 0.55;
    const duty = Math.max(0, (Math.abs(command) - STUDIO_DEAD_ZONE) / (1 - STUDIO_DEAD_ZONE));
    // Drive response without road load. The contact step applies resistance
    // once, as torque, so a wheel off the ground can spin freely.
    const target = Math.sign(command) * duty * voltageRatio;
    const braking = !target || target * speed < 0;
    const tau = 0.085 * (braking ? 0.55 : 1) * (1 + 0.35 * inertiaRatio);
    speed += (target - speed) * -Math.expm1(-seconds / tau);
    return speed;
  };
}
