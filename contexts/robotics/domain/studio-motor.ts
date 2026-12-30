// Studio v29, drive model on/cK. These are teaching-kit parameters,
// not bench measurements. Shared with the controller and example generator.
export const STUDIO_MOTION_RPM = { ev3: 160, round: 140, user: 200 } as const;

export const stallTorque = (model: 'round' | 'user') => (model === 'round' ? 0.035 : 0.1);

// The encoder controller requests angular velocity, whereas drive()/wheels()
// set power directly. Compensate only for velocity regulation and still
// respect the chosen power limit. No boost is applied to an open-loop drive.
export function studioPowerForSpeed(
  model: 'round' | 'user',
  supply: number,
  massPerMotor: number,
  radius: number,
  ideal: boolean,
) {
  const { voltageRatio, rollingLoad } = motorLoad(supply, massPerMotor, radius, stallTorque(model));
  const rpm = STUDIO_MOTION_RPM[model];
  return (speed: number, limit: number) => {
    if (!speed) return 0;
    const ratio = Math.abs(speed) / rpm;
    const power = ideal
      ? ratio / 0.55
      : voltageRatio
        ? 0.07 + (0.93 * (ratio + rollingLoad)) / voltageRatio
        : 0;
    return Math.sign(speed) * Math.min(limit, power * rpm);
  };
}
function motorLoad(supply: number, massPerMotor: number, radius: number, stallNm: number) {
  // TT and N20 both have a 6 V rating and the L298N bridge in these builds.
  return {
    voltageRatio: Math.min(1.6, Math.max(0, (supply - 1.6) / 6)),
    rollingLoad: (massPerMotor * 9.81 * 0.025 * radius) / stallNm,
  };
}

export function studioMotorResponse(
  supply: number,
  massPerMotor: number,
  radius: number,
  stallNm: number,
  ideal: boolean,
) {
  const { voltageRatio, rollingLoad } = motorLoad(supply, massPerMotor, radius, stallNm);
  let speed = 0;
  return (command: number, seconds: number) => {
    if (ideal) return command * 0.55;
    const duty = Math.max(0, (Math.abs(command) - 0.07) / 0.93);
    // Floor rolling resistance only. Gravity on a ramp, traction and external
    // loads are already solved at the contact patches of the actual chassis.
    const target = Math.sign(command) * Math.max(0, duty * voltageRatio - rollingLoad);
    const braking = !target || target * speed < 0;
    const tau = 0.085 * (braking ? 0.55 : 1) * (1 + 0.35 * rollingLoad);
    speed += (target - speed) * -Math.expm1(-seconds / tau);
    return speed;
  };
}
