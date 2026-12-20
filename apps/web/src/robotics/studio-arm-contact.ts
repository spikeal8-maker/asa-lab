import { graspSurface } from '@asa-lab/robotics/world-document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { isRoboticsWorldV3 } from './world';
import { STUDIO_ARM_TOOLS } from '@asa-lab/robotics/document';
import type { RoboticsWorldState } from './world';
import type { RoboticsProject } from './robotics-project';
import { getAssemblyParts, getManipulatorPose, type ArmConfig } from './studio-arm-model.js';

// Contact detection uses the same tool centre as the drawing. The original
// tabletop integrator remains available for earlier project profiles.
const gravity = 9.81;
type Grip = NonNullable<RoboticsWorldState['grasp']>;
export function armTable({ world }: RoboticsProject) {
  const spatial =
    isRoboticsWorldV3(world) && world.physicsProfile === 'rigid-body-3d-v1'
      ? createSpatialPhysics(world, undefined, true)
      : undefined;
  const items = new Map(world.field.bodies?.map((body) => [body.id, body]));
  let onPaper = false;
  let missed: string | undefined;
  let dropped: Grip | undefined;
  let held:
    | {
        id: string;
        tool: string;
        opening: number;
        dx: number;
        dy: number;
        dz: number;
        heading: number;
        height: number;
        gripYaw: number;
        ax: number;
        ay: number;
        az: number;
      }
    | undefined;
  let previousTarget:
    { x: number; y: number; z: number; vx: number; vy: number; vz: number } | undefined;
  const falling = new Map<string, number>();
  let previousGap = 0.066;
  let previousVacuum = false;
  return function update(
    state: RoboticsWorldState,
    arm: ArmConfig,
    us: number,
  ): RoboticsWorldState {
    const dt = (us - state.atMicroseconds) / 1e6;
    const pose = getManipulatorPose({ manipulator: arm });
    const { tcp, toolRotation } = pose;
    const { headingRadians: a, xMeters: x, yMeters: y } = state.pose;
    const px = x - tcp.z * Math.cos(a) + tcp.x * Math.sin(a);
    const py = y - tcp.z * Math.sin(a) - tcp.x * Math.cos(a);
    const lateral = tcp.clone().set(1, 0, 0).applyQuaternion(toolRotation);
    const yaw = a + Math.atan2(-lateral.x, -lateral.z);
    const suction = arm.tool === 'suction';
    const vacuum = suction && arm.toolActive;
    const gap = 0.006 + 0.06 * arm.gripper;
    const rating = STUDIO_ARM_TOOLS.find((t) => t.id === arm.tool)!.maxMass * gravity;
    if (suction ? !vacuum : arm.tool !== 'gripper' || gap > previousGap) dropped = undefined;
    let grasp: Grip = dropped ?? { massKg: 0, forceN: 0, requiredN: 0, overload: false };
    const bodies = state.bodies?.map((body) => {
      const shape = items.get(body.id);
      if (!shape || (shape.kind === 'box' && shape.fixed)) return body;
      const z = body.elevationMeters ?? 0;
      const face = graspSurface(
        { ...shape, headingRadians: body.headingRadians },
        body.spatial?.rotation,
      );
      const c = Math.cos(face.heading),
        s = Math.sin(face.heading);
      const dx = body.xMeters - px,
        dy = body.yMeters - py;
      const alignment = yaw - face.heading;
      const span =
        shape.kind === 'can'
          ? shape.radiusMeters * 2
          : Math.abs(Math.cos(alignment)) * face.width + Math.abs(Math.sin(alignment)) * face.depth;
      const across = dx * Math.cos(yaw) + dy * Math.sin(yaw);
      const along = dy * Math.cos(yaw) - dx * Math.sin(yaw);
      const upright = face.flat;
      const vertical = tcp.clone().set(0, 1, 0).applyQuaternion(toolRotation).y;
      const centered =
        shape.kind === 'can'
          ? Math.hypot(dx, dy) <= shape.radiusMeters - 0.008
          : Math.abs(dx * c + dy * s) <= face.width / 2 - (suction ? 0.008 : 0) &&
            Math.abs(dy * c - dx * s) <= face.depth / 2 - (suction ? 0.008 : 0);
      // A nominal 8 kPa pressure difference on a 16 mm cup, or two
      // 3 N pads limited by Coulomb friction. Limits are estimates.
      // A cup must support both the normal load and its overturning
      // moment about the rim. The lever is fixed at first contact.
      const eccentricity = held?.id === body.id ? Math.hypot(held.dx, held.dy) : Math.hypot(dx, dy);
      const vacuumForce = 8000 * Math.PI * 0.008 ** 2;
      const support = Math.min(
        rating,
        suction
          ? (vacuumForce * 0.008) / (0.008 + eccentricity)
          : 2 * 3 * shape.contactFrictionCoefficient,
      );
      const weight = shape.massKg * gravity;
      const closing =
        arm.tool === 'gripper' &&
        gap < previousGap &&
        gap <= span &&
        previousGap >= span &&
        span <= 0.066;
      const clearance = tcp.y - z - face.height;
      // Both opposed pads must reach the part. A suction cup also needs
      // its entire lip on a face and the approach normal to that face.
      const touching = !spatial
        ? Math.abs(clearance) < 0.012
        : upright &&
          vertical > 0.99 &&
          (suction
            ? Math.abs(clearance) <= 0.002
            : Math.abs(across) <= 0.003 &&
              Math.abs(along) <= 0.009 &&
              clearance <= 0.001 &&
              clearance >= -0.028);
      const failedContact =
        missed === body.id && (suction ? vacuum : arm.tool === 'gripper' && gap <= span);
      if (
        !held &&
        !dropped &&
        centered &&
        touching &&
        ((vacuum && !previousVacuum) || closing || failedContact)
      ) {
        const overload = weight > support;
        missed = overload ? body.id : undefined;
        grasp = {
          massKg: shape.massKg,
          forceN: support,
          requiredN: weight,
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
            height: face.height,
            gripYaw: yaw,
            ax: 0,
            ay: 0,
            az: 0,
          };
      }
      if (held?.id === body.id) {
        if (held.tool === arm.tool && (suction ? vacuum : gap <= held.opening + 0.0001)) {
          const turn = yaw - held.gripYaw;
          const nx = px + held.dx * Math.cos(turn) - held.dy * Math.sin(turn);
          const ny = py + held.dx * Math.sin(turn) + held.dy * Math.cos(turn);
          const nz = Math.max(0, tcp.y + held.dz);
          const vx = dt ? (nx - (previousTarget?.x ?? body.xMeters)) / dt : 0,
            vy = dt ? (ny - (previousTarget?.y ?? body.yMeters)) / dt : 0;
          const vz = dt ? (nz - (previousTarget?.z ?? z)) / dt : 0;
          // Estimate contact acceleration over 40 ms of pad/cup compliance.
          // This filters discontinuous keyframe velocities on the 5 ms clock.
          const gain = dt > 0 ? -Math.expm1(-dt / 0.04) : 0;
          if (dt > 0) {
            held.ax +=
              gain * ((vx - (previousTarget?.vx ?? body.velocityXMetersPerSecond)) / dt - held.ax);
            held.ay +=
              gain * ((vy - (previousTarget?.vy ?? body.velocityYMetersPerSecond)) / dt - held.ay);
            held.az +=
              gain * ((vz - (previousTarget?.vz ?? falling.get(body.id) ?? 0)) / dt - held.az);
          }
          // The cup resists transverse acceleration through friction from
          // the pressure difference. Peel and shear share the same seal.
          const shear = shape.massKg * Math.hypot(held.ax, held.ay);
          const normal = shape.massKg * (gravity + held.az);
          const requiredN = suction
            ? Math.hypot(
                Math.max(0, normal),
                (shear * support) / Math.max(1e-8, vacuumForce * shape.contactFrictionCoefficient),
              )
            : Math.hypot(normal, shear);
          const blocked =
            spatial &&
            previousTarget &&
            Math.hypot(
              previousTarget.x - body.xMeters,
              previousTarget.y - body.yMeters,
              previousTarget.z - z,
            ) > 0.014;
          if (requiredN <= support && !blocked) {
            previousTarget = { x: nx, y: ny, z: nz, vx, vy, vz };
            falling.set(body.id, vz);
            grasp = {
              id: body.id,
              massKg: shape.massKg,
              forceN: support,
              requiredN,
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
          // Retain the last free velocity and keep the peak visible until
          // the jaws reopen or the vacuum is turned off.
          dropped = grasp = { massKg: shape.massKg, forceN: support, requiredN, overload: true };
        }
        held = undefined;
        previousTarget = undefined;
      }
      if (spatial || !falling.has(body.id) || !dt) return body;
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
      if (!onPaper || !last || Math.hypot(last.xMeters - px, last.yMeters - py) > 0.0005)
        trail = [
          ...trail.slice(-799),
          {
            xMeters: px,
            yMeters: py,
            headingRadians: 0,
            ...(!onPaper ? { penStart: true as const } : {}),
          },
        ];
      onPaper = true;
    } else onPaper = false;
    const grip = grasp as Grip;
    const goal = bodies?.find((b) => b.id === grip.id);
    const hand = goal
      ? {
          id: goal.id,
          x: goal.xMeters,
          y: goal.yMeters,
          z: (goal.elevationMeters ?? 0) + (held?.height ?? items.get(goal.id)!.heightMeters) / 2,
          angle: goal.headingRadians,
          force: grip.forceN,
          contact: {
            x: px,
            y: py,
            z: Math.min(
              tcp.y + (suction ? 0 : 0.008),
              (goal.elevationMeters ?? 0) + (held?.height ?? items.get(goal.id)!.heightMeters),
            ),
            axis: yaw,
            span: held?.opening ?? gap,
            cup: suction,
          },
        }
      : undefined;
    const frame = toolRotation
      .clone()
      .setFromAxisAngle(tcp.clone().set(0, 0, 1), a)
      .multiply(toolRotation.clone().set(0.5, -0.5, -0.5, 0.5));
    const visible =
      grip.opening === undefined
        ? pose
        : getManipulatorPose({ manipulator: { ...arm, gripper: grip.opening } });
    const parts =
      spatial && dt
        ? getAssemblyParts({ manipulator: arm }, visible)
            .filter((p) =>
              /^arm-(?:base|turret|shoulder|upper|fore|elbow|wrist|tool|finger-left|finger-right|suction-cup|suction-neck|pen-shaft)$/.test(
                p.id,
              ),
            )
            .map((part) => {
              const [u, v, w] = part.center;
              return {
                id: part.id,
                size: part.size,
                center: [
                  x - w * Math.cos(a) + u * Math.sin(a),
                  y - w * Math.sin(a) - u * Math.cos(a),
                  v,
                ] as const,
                rotation: frame
                  .clone()
                  .multiply(toolRotation.clone().fromArray(part.quaternion))
                  .toArray(),
                pad: part.style === 'finger' || part.style === 'suction-cup',
                round: ['base', 'turret', 'suction-cup', 'suction-neck', 'pen-shaft'].includes(
                  part.style,
                ),
              };
            })
        : [];
    const result = spatial ? (dt ? spatial.step(0, 0, hand, parts) : spatial.read()) : undefined;
    // Project each contact onto its upstream axes in the same coordinate
    // system as the rendered links. A parallel carrier does not tilt with
    // either driving link, so its virtual pivots translate with the elbow.
    const reaction = arm.angles.map(() => 0);
    const contacts = spatial?.armReactions();
    if (contacts?.length) {
      const parallel = arm.kind === 'parallel';
      const toWorld = (v: typeof tcp) =>
        v
          .clone()
          .set(
            x - v.z * Math.cos(a) + v.x * Math.sin(a),
            y - v.z * Math.sin(a) - v.x * Math.cos(a),
            v.y,
          );
      const base = toWorld(pose.base),
        elbow = toWorld(pose.elbow),
        wrist = toWorld(pose.wrist);
      const up = base.clone().set(0, 0, 1);
      const pitch = up
        .clone()
        .set(-1, 0, 0)
        .applyQuaternion(pose.rotation)
        .applyQuaternion(frame.clone().multiply(toolRotation.clone().invert()));
      const roll = up.clone().set(0, 1, 0).applyQuaternion(frame);
      for (const { part, point, force } of contacts) {
        if (part === 'arm-base') continue;
        const p = base.clone().fromArray(point),
          f = base.clone().fromArray(force);
        const moment = (origin: typeof p, axis: typeof p) =>
          p.clone().sub(origin).cross(f).dot(axis);
        reaction[0]! += moment(base, up);
        if (part === 'arm-turret' || part === 'arm-shoulder') continue;
        if (part === 'arm-upper' || part === 'arm-elbow') {
          reaction[1]! += moment(base, pitch);
          continue;
        }
        const end = part !== 'arm-fore' && part !== 'arm-wrist';
        reaction[1]! += moment(parallel ? p.clone().sub(elbow).add(base) : base, pitch);
        reaction[2]! += moment(parallel && end ? p.clone().sub(wrist).add(elbow) : elbow, pitch);
        if (end) {
          if (!parallel) reaction[3]! -= moment(wrist, pitch);
          reaction[reaction.length - 1]! += moment(wrist, roll);
        }
      }
    }
    // A blocked part can slip out while the programmed TCP continues.
    // Release the constraints before the next substep and require reopening.
    if (hand && spatial?.releaseIfSeparated()) {
      dropped = grasp = {
        massKg: grip.massKg,
        forceN: grip.forceN,
        requiredN: grip.requiredN,
        overload: true,
      };
      held = undefined;
      previousTarget = undefined;
      missed = undefined;
    }
    return {
      ...state,
      ...(result ?? (bodies ? { bodies } : {})),
      grasp,
      jointReactionsNm: reaction,
      trail,
      penTrace: true,
      atMicroseconds: us,
      physicsAtMicroseconds: us,
    };
  };
}
