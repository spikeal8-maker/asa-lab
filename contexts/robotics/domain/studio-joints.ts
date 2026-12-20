import { STUDIO_ARM_TOOLS, type StudioArmTool } from './studio-assembly.js';

interface Mechanism {
  kind: 'parallel' | 'articulated';
  upperLength: number;
  foreLength: number;
  wristExtension: number;
  angles: readonly number[];
  limits: readonly (readonly [number, number])[];
}
export interface JointSample {
  degrees: number;
  target: number;
  rate: number;
  torqueNm: number;
  gravityNm: number;
  inertiaKgM2: number;
  powerW: number;
  derated?: boolean;
  heatRatio?: number;
  limited: boolean;
  blocked: boolean;
}
const rad = Math.PI / 180;
const clamp = (v: number, max: number) => Math.max(-max, Math.min(max, v));

// Estimated teaching servos. Stall torque in Nm, no-load rate in deg/s,
// reflected gear inertia in kg m². No measured current or hardware rating.
const base = [1.1, 230, 0.0012] as const;
const shoulder = [1.75, 190, 0.0009] as const;
const elbow = [1.15, 210, 0.0006] as const;
const tilt = [0.39, 240, 0.00022] as const;
const roll = [0.23, 280, 0.00015] as const;

export function createJointDrive(arm: Mechanism) {
  const parallel = arm.kind === 'parallel';
  const motors = parallel ? [base, shoulder, elbow, roll] : [base, shoulder, elbow, tilt, roll];
  const n = motors.length;
  const q = arm.angles.map((a) => a * rad),
    velocity = q.map(() => 0);
  const heat = q.map(() => 0);
  const blockedFor = q.map(() => 0);
  const zero = () => Array<number>(n).fill(0);
  // Angles from the upward vertical, positive towards the front. A parallelogram
  // has an absolute second link angle and keeps its tool pointing down.
  const axes = parallel
    ? [
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 0],
      ]
    : [
        [0, 1, 0, 0, 0],
        [0, 1, 1, 0, 0],
        [0, 1, 1, -1, 0],
      ];
  return (
    target: readonly number[],
    tool: StudioArmTool,
    loadKg: number,
    dt: number,
    external: readonly number[] = [],
  ) => {
    const inertia = motors.map((m, i) => motors.map((_, j) => (i === j ? Number(m[2]) : 0)));
    const bias = zero(),
      gravity = zero();
    const lengths = [
      arm.upperLength,
      arm.foreLength,
      arm.wristExtension + STUDIO_ARM_TOOLS.find((t) => t.id === tool)!.length,
    ];
    const angles = [
      q[1]!,
      parallel ? Math.PI / 2 + q[2]! : q[1]! + q[2]!,
      parallel ? Math.PI : Math.PI / 2 + q[1]! + q[2]! - q[3]!,
    ];
    const links = axes.map((row, k) => ({
      row,
      r: lengths[k]! * Math.sin(angles[k]!),
      z: lengths[k]! * Math.cos(angles[k]!),
      rate: row.reduce((v, c, i) => v + c * velocity[i]!, 0),
    }));
    // Accumulate JᵀmJ and Jᵀm(J'·v + g) for link, servo and payload masses.
    // Two Gauss points integrate a uniform rod's second moment exactly.
    function point(mass: number, link: number, fraction: number, polar = 0) {
      if (mass <= 0) return;
      const dr = zero(),
        dz = zero();
      let r = 0,
        rdot = 0,
        ar = 0,
        az = 0;
      for (let k = 0; k <= link; k++) {
        const l = links[k]!,
          f = k === link ? fraction : 1;
        r += l.r * f;
        rdot += l.z * l.rate * f;
        ar -= l.r * l.rate * l.rate * f;
        az -= l.z * l.rate * l.rate * f;
        for (let i = 1; i < n - 1; i++) {
          dr[i]! += l.row[i]! * l.z * f;
          dz[i]! -= l.row[i]! * l.r * f;
        }
      }
      const yaw = velocity[0]!;
      ar -= yaw * yaw * r;
      inertia[0]![0]! += mass * (r * r + polar);
      bias[0]! += 2 * mass * r * rdot * yaw;
      inertia[n - 1]![n - 1]! += mass * polar;
      for (let i = 1; i < n - 1; i++) {
        gravity[i]! += mass * 9.81 * dz[i]!;
        bias[i]! += mass * (dr[i]! * ar + dz[i]! * (az + 9.81));
        for (let j = 1; j < n - 1; j++)
          inertia[i]![j]! += mass * (dr[i]! * dr[j]! + dz[i]! * dz[j]!);
      }
    }
    for (const f of [0.5 - 1 / Math.sqrt(12), 0.5 + 1 / Math.sqrt(12)]) {
      point(arm.upperLength * (parallel ? 0.35 : 0.26), 0, f);
      point(arm.foreLength * (parallel ? 0.3 : 0.22), 1, f);
    }
    point(0.052, 0, 1);
    point(parallel ? 0.043 : 0.074, 1, 1);
    point(tool === 'gripper' ? 0.085 : tool === 'suction' ? 0.051 : 0.034, 2, 0.47, 0.028 ** 2);
    point(loadKg, 2, 1, 0.019 ** 2);
    const requested = motors.map(([, freeRate], i) => {
      const distance = target[i]! * rad - q[i]!;
      const limit = Math.min(
        freeRate * rad,
        Math.sqrt((2 * Math.abs(distance) * motors[i]![0]) / inertia[i]![i]!),
      );
      return dt ? (clamp(distance / dt, limit) - velocity[i]!) / dt : 0;
    });
    const torque = motors.map(([stall, free], i) => {
      const command = inertia[i]!.reduce(
        (v, c, j) => v + c * requested[j]!,
        bias[i]! - (external[i] ?? 0),
      );
      const emf = clamp(velocity[i]! / (free * rad), 1);
      // A loaded joint consumes torque even while stationary. Share the
      // thermal model of the wheel drives but keep a separate winding
      // estimate per servo. Teaching estimates, not a temperature in °C.
      const bound = stall / Math.max(1, heat[i]!);
      const actual = clamp(
        Math.min(
          stall * (1 - Math.max(0, emf)),
          Math.max(-stall * (1 + Math.min(0, emf)), command),
        ),
        bound,
      );
      const normalized = actual / (0.4 * stall);
      heat[i]! += (normalized * normalized - heat[i]!) * -Math.expm1(-dt / 30);
      return actual;
    });
    // Solve the coupled acceleration under the available torque. Saturating
    // a shoulder changes the acceleration seen at the elbow and wrist.
    const accel = requested.slice();
    for (let pass = 0; pass < 12; pass++) {
      let residual = 0;
      for (let i = 0; i < n; i++) {
        const error =
          torque[i]! +
          (external[i] ?? 0) -
          bias[i]! -
          inertia[i]!.reduce((sum, c, j) => sum + c * accel[j]!, 0);
        residual = Math.max(residual, Math.abs(error));
        accel[i]! += error / inertia[i]![i]!;
      }
      if (residual < 1e-9) break;
    }
    return motors.map(([, free], i): JointSample => {
      const [min, max] = arm.limits[i]!;
      const before = q[i]!,
        goal = target[i]!;
      const speed = clamp(velocity[i]! + accel[i]! * dt, free * rad);
      const next = Math.min(max * rad, Math.max(min * rad, before + speed * dt));
      const atTarget = Math.abs(next - goal * rad) < 1e-9;
      q[i] = atTarget ? goal * rad : next;
      velocity[i] = next === min * rad || next === max * rad ? 0 : speed;
      const limited = Math.abs(accel[i]! - requested[i]!) > 1e-5;
      const resisting = (goal * rad - before) * speed <= 0 || Math.abs(speed) < 0.01;
      blockedFor[i] = limited && resisting && !atTarget ? blockedFor[i]! + dt : 0;
      return {
        degrees: atTarget ? goal : next / rad,
        target: goal,
        rate: velocity[i]! / rad,
        powerW: torque[i]! * velocity[i]!,
        torqueNm: torque[i]!,
        gravityNm: gravity[i]!,
        inertiaKgM2: inertia[i]![i]!,
        limited,
        heatRatio: heat[i]!,
        derated: heat[i]! > 1,
        blocked: blockedFor[i]! > 0.15,
      };
    });
  };
}
