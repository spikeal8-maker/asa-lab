import type { RoboticsWorldState } from './world';
import type { RoboticsProject } from './robotics-project';
import { getManipulatorPose, type ArmConfig } from './studio-arm-model.js';

// The pads, cup and tip use the same TCP as the drawing. Tabletop approximation:
// vertical gravity, horizontal slip and impact, no stacking or 3D tumbling.
const gravity = 9.81;
export function armTable({ world }: RoboticsProject) {
  const items = new Map(world.field.bodies?.map((body) => [body.id, body]));
  let missed: string | undefined;
  let held:
    | {
        id: string;
        tool: string;
        opening: number;
        dx: number;
        dy: number;
        dz: number;
        heading: number;
        gripYaw: number;
      }
    | undefined;
  const falling = new Map<string, number>();
  let previousGap = 0.066;
  let previousVacuum = false;
  return function update(
    state: RoboticsWorldState,
    arm: ArmConfig,
    us: number,
  ): RoboticsWorldState {
    const dt = (us - state.atMicroseconds) / 1e6;
    const { tcp, toolRotation } = getManipulatorPose({ manipulator: arm });
    const { headingRadians: a, xMeters: x, yMeters: y } = state.pose;
    const px = x - tcp.z * Math.cos(a) + tcp.x * Math.sin(a);
    const py = y - tcp.z * Math.sin(a) - tcp.x * Math.cos(a);
    const lateral = tcp.clone().set(1, 0, 0).applyQuaternion(toolRotation);
    const yaw = a + Math.atan2(-lateral.x, -lateral.z);
    const suction = arm.tool === 'suction';
    const vacuum = suction && arm.toolActive;
    const gap = 0.006 + 0.06 * arm.gripper;
    let grasp: NonNullable<RoboticsWorldState['grasp']> = { massKg: 0, forceN: 0, overload: false };
    const bodies = state.bodies?.map((body) => {
      const shape = items.get(body.id);
      if (!shape || (shape.kind === 'box' && shape.fixed)) return body;
      const z = body.elevationMeters ?? 0;
      const c = Math.cos(body.headingRadians),
        s = Math.sin(body.headingRadians);
      const dx = body.xMeters - px,
        dy = body.yMeters - py;
      const alignment = yaw - body.headingRadians;
      const span =
        shape.kind === 'can'
          ? shape.radiusMeters * 2
          : Math.abs(Math.cos(alignment)) * shape.widthMeters +
            Math.abs(Math.sin(alignment)) * shape.depthMeters;
      const centered =
        shape.kind === 'can'
          ? Math.hypot(dx, dy) <= shape.radiusMeters - 0.008
          : Math.abs(dx * c + dy * s) <= shape.widthMeters / 2 - (suction ? 0.008 : 0) &&
            Math.abs(dy * c - dx * s) <= shape.depthMeters / 2 - (suction ? 0.008 : 0);
      // A nominal 8 kPa pressure difference on a 16 mm cup, or two
      // 3 N pads limited by Coulomb friction. Limits are estimates.
      const support = suction
        ? 8000 * Math.PI * 0.008 ** 2
        : 2 * 3 * shape.contactFrictionCoefficient;
      const weight = shape.massKg * gravity;
      const closing =
        arm.tool === 'gripper' &&
        gap < previousGap &&
        gap <= span &&
        previousGap >= span &&
        span <= 0.066;
      const touching = Math.abs(tcp.y - z - shape.heightMeters) < 0.012;
      const failedContact =
        missed === body.id && (suction ? vacuum : arm.tool === 'gripper' && gap <= span);
      if (
        !held &&
        centered &&
        touching &&
        ((vacuum && !previousVacuum) || closing || failedContact)
      ) {
        const overload = weight > support;
        missed = overload ? body.id : undefined;
        grasp = {
          massKg: shape.massKg,
          forceN: support,
          overload,
          ...(overload && !suction ? { opening: (span - 0.006) / 0.06 } : {}),
        };
        if (!overload)
          held = {
            id: body.id,
            tool: arm.tool,
            opening: span,
            dx,
            dy,
            dz: z - tcp.y,
            heading: body.headingRadians,
            gripYaw: yaw,
          };
      }
      if (held?.id === body.id) {
        if (held.tool === arm.tool && (suction ? vacuum : gap <= held.opening + 0.0001)) {
          const turn = yaw - held.gripYaw;
          const nx = px + held.dx * Math.cos(turn) - held.dy * Math.sin(turn);
          const ny = py + held.dx * Math.sin(turn) + held.dy * Math.cos(turn);
          const nz = Math.max(0, tcp.y + held.dz);
          const vx = dt ? (nx - body.xMeters) / dt : 0,
            vy = dt ? (ny - body.yMeters) / dt : 0;
          const vz = dt ? (nz - z) / dt : 0;
          falling.set(body.id, vz);
          grasp = {
            id: body.id,
            massKg: shape.massKg,
            forceN: support,
            overload: false,
            ...(!suction ? { opening: (held.opening - 0.006) / 0.06 } : {}),
          };
          return {
            ...body,
            xMeters: nx,
            yMeters: ny,
            headingRadians: held.heading + turn,
            elevationMeters: nz,
            velocityXMetersPerSecond: vx,
            velocityYMetersPerSecond: vy,
          };
        }
        held = undefined;
      }
      if (!falling.has(body.id) || !dt) return body;
      const vz = falling.get(body.id)!;
      const nextZ = z + (vz - (gravity * dt) / 2) * dt;
      let speed = vz - gravity * dt;
      let vx = body.velocityXMetersPerSecond,
        vy = body.velocityYMetersPerSecond;
      if (nextZ <= 0) {
        speed = speed < -0.1 ? -speed * shape.restitution : 0;
        const slip = Math.hypot(vx, vy);
        if (slip) {
          const factor = Math.max(0, 1 - (shape.slidingFrictionCoefficient * gravity * dt) / slip);
          vx *= factor;
          vy *= factor;
        }
      }
      const rx =
        shape.kind === 'can'
          ? shape.radiusMeters
          : (Math.abs(c) * shape.widthMeters + Math.abs(s) * shape.depthMeters) / 2;
      const ry =
        shape.kind === 'can'
          ? shape.radiusMeters
          : (Math.abs(s) * shape.widthMeters + Math.abs(c) * shape.depthMeters) / 2;
      const nx = body.xMeters + vx * dt,
        ny = body.yMeters + vy * dt;
      if (nx < rx || nx > world.field.widthMeters - rx) vx *= -shape.restitution;
      if (ny < ry || ny > world.field.heightMeters - ry) vy *= -shape.restitution;
      if (!speed && !vx && !vy && nextZ <= 0) falling.delete(body.id);
      else falling.set(body.id, speed);
      return {
        ...body,
        xMeters: Math.max(rx, Math.min(world.field.widthMeters - rx, nx)),
        yMeters: Math.max(ry, Math.min(world.field.heightMeters - ry, ny)),
        elevationMeters: Math.max(0, nextZ),
        velocityXMetersPerSecond: vx,
        velocityYMetersPerSecond: vy,
      };
    });
    if (!grasp.overload) missed = undefined;
    previousGap = gap;
    previousVacuum = vacuum;
    let trail = state.trail;
    if (arm.tool === 'pen' && arm.toolActive && tcp.y <= 0.003 && tcp.y >= -0.006) {
      const last = trail.at(-1);
      if (!last || Math.hypot(last.xMeters - px, last.yMeters - py) > 0.0005)
        trail = [...trail.slice(-799), { xMeters: px, yMeters: py, headingRadians: 0 }];
    }
    return {
      ...state,
      ...(bodies ? { bodies } : {}),
      grasp,
      trail,
      atMicroseconds: us,
      physicsAtMicroseconds: us,
    };
  };
}
