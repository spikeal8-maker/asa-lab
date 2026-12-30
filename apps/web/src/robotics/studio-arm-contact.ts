import {
  basis,
  bodyExtents,
  bodyRotation,
  graspSurface,
  type RoboticsBody,
  type RoboticsBall,
  type RoboticsObjectMaterial,
} from '@asa-lab/robotics/world-document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { legacySealedTop } from './studio-field-library';
import { isRoboticsWorldV3 } from './world';
import { STUDIO_ARM_TOOLS } from '@asa-lab/robotics/document';
import type { RoboticsWorldState } from './world';
import type { RoboticsProject } from './robotics-project';
import { getAssemblyParts, getManipulatorPose, type ArmConfig } from './studio-arm-model.js';

// Contact detection uses the same tool centre as the drawing. The original
// tabletop integrator remains available for earlier project profiles.
const gravity = 9.81;
// Finger pads in studio-arm-model are 18 mm wide and extend 58 mm from
// the tool centre. The gearbox begins 55 mm above the fingertip.
const halfPad = 0.009;
type Patch = readonly [number, number, number];
type Contact = { span: number; points: Patch[] };
type Face = ReturnType<typeof graspSurface>;

// Clip the footprint to the actual finger strip. A corner outside the
// strip cannot stop a finger, even when it is the widest point of the box.
function padEdges(face: Face, across: number, along: number, yaw: number) {
  const c = Math.cos(face.heading - yaw),
    s = Math.sin(face.heading - yaw);
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([i, j]) => {
    const x = (i! * face.width) / 2,
      y = (j! * face.depth) / 2;
    return { u: across + x * c - y * s, v: along + x * s + y * c };
  });
  const ends: { u: number; v: number }[] = [];
  for (const [i, p] of corners.entries()) {
    if (Math.abs(p.v) <= halfPad) ends.push(p);
    const q = corners[(i + 1) % 4]!;
    if (p.v === q.v) continue;
    for (const v of [-halfPad, halfPad]) {
      const t = (v - p.v) / (q.v - p.v);
      if (t > 0 && t < 1) ends.push({ u: p.u + t * (q.u - p.u), v });
    }
  }
  if (!ends.length) return [];
  function edge(u: number) {
    const points = ends.filter((p) => Math.abs(p.u - u) < 1e-9);
    return { u, v: points.reduce((sum, p) => sum + p.v, 0) / points.length };
  }
  const projections = ends.map((p) => p.u);
  return [edge(Math.min(...projections)), edge(Math.max(...projections))];
}

function jawContact(
  shape: RoboticsBody | RoboticsBall,
  face: Face,
  x: number,
  y: number,
  px: number,
  py: number,
  yaw: number,
  tip: number,
  bottom: number,
): Contact | undefined {
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  const across = (x - px) * c + (y - py) * s,
    along = (y - py) * c - (x - px) * s;
  const top = bottom + face.height;
  if (!face.flat || top <= tip || top > tip + 0.055) return;
  const ball = !('kind' in shape);
  const middle = bottom + face.height / 2;
  if (ball && middle < tip) return;
  const start = Math.max(bottom, tip);
  const levels = ball ? [middle] : [start + (top - start) / 4, top - (top - start) / 4];
  let edges;
  if (!ball && shape.kind === 'box') {
    edges = padEdges(face, across, along, yaw);
  } else {
    // A round load needs opposed normals across a diameter. Beyond the
    // pad ends both edges press on the same side and push the load away.
    if (Math.abs(along) > halfPad + 1e-9) return;
    edges = [-1, 1].map((side) => ({ u: across + side * shape.radiusMeters, v: along }));
  }
  const [lo, hi] = edges;
  // At most a millimetre of compliance on either side. An off-centre
  // load must be pushed into place by the solver before both pads hold.
  if (!lo || !hi || Math.abs(lo.u + hi.u) > 0.002) return;
  const span = hi.u - lo.u;
  if (span < 0.006 || span > 0.066) return;
  const points = edges.flatMap(({ u, v }) =>
    levels.map((z): Patch => [px + u * c - v * s, py + u * s + v * c, z]),
  );
  return { span, points };
}

function canSeal(
  shape: RoboticsBody,
  face: Face,
  dx: number,
  dy: number,
  rotation: ReturnType<typeof bodyRotation>,
  legacyTop: boolean,
) {
  const finish = shape.appearance;
  const prepared = finish?.suctionSurface === 'sealed-top' || legacyTop;
  if (
    finish?.suctionSurface === 'porous' ||
    (!prepared && finish && ['foam', 'felt', 'wood', 'paper'].includes(finish.material))
  )
    return false;
  const axes = basis(rotation);
  // A seal needs the whole 16 mm rim on one flat face. Turning a treated
  // cube on its side exposes untreated foam.
  if (prepared ? axes[2][2] < 0.999 : !axes.some((axis) => Math.abs(axis[2]) > 0.999)) return false;
  const c = Math.cos(face.heading),
    s = Math.sin(face.heading);
  const usable = prepared ? 0.94 : 1;
  return shape.kind === 'can'
    ? Math.hypot(dx, dy) + 0.008 <= shape.radiusMeters
    : Math.abs(dx * c + dy * s) + 0.008 <= (face.width * usable) / 2 &&
        Math.abs(dy * c - dx * s) + 0.008 <= (face.depth * usable) / 2;
}

// Estimated local spring rates (N/m) under the 18 mm pads. These are
// effective rates of the contact region, not bulk material constants.
const surfaceRate: Record<RoboticsObjectMaterial, number> = {
  foam: 1500,
  felt: 2400,
  paper: 3400,
  rubber: 4800,
  clay: 6500,
  pvc: 22000,
  plastic: 40000,
  wood: 80000,
  aluminium: 180000,
  ceramic: 250000,
};
const padRate = 12000;
const maxClamp = 3;

function squeeze(span: number, gap: number, rate: number) {
  // Both pad linings and the load compress in series. The servo cannot
  // exceed 3 N per jaw, the mechanical end stop, or 10% local strain.
  const stiffness = 1 / (2 / padRate + 1 / rate);
  const compressionMeters = Math.max(
    0,
    Math.min(span - gap, span - 0.006, span * 0.1, maxClamp / stiffness),
  );
  const clampN = Math.min(maxClamp, stiffness * compressionMeters);
  return {
    clampN,
    compressionMeters,
    opening: Math.max(0, (span - compressionMeters - 0.006) / 0.06),
  };
}

type Grip = NonNullable<RoboticsWorldState['grasp']>;
export function armTable({ world }: RoboticsProject) {
  const spatial =
    isRoboticsWorldV3(world) && world.physicsProfile === 'rigid-body-3d-v1'
      ? createSpatialPhysics(world, undefined, true)
      : undefined;
  const items = new Map<string, RoboticsBody | RoboticsBall>();
  const legacy = new Set<string>();
  for (const body of world.field.bodies ?? []) {
    items.set(body.id, body);
    if (legacySealedTop(world.field, body)) legacy.add(body.id);
  }
  if (spatial) for (const ball of world.field.balls) items.set(ball.id, ball);
  let onPaper = false;
  let missed: string | undefined;
  let dropped: Grip | undefined;
  let held:
    | {
        id: string;
        tool: string;
        opening: number;
        stiffness: number;
        points?: Patch[];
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
  let previousGap: number | undefined;
  let unloading: { id: string; span: number } | undefined;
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
    if (held && held.tool !== arm.tool) {
      held = undefined;
      previousTarget = undefined;
    }
    const gap = 0.006 + 0.06 * arm.gripper;
    if (unloading && (arm.tool !== 'gripper' || gap >= unloading.span)) unloading = undefined;
    const rating = STUDIO_ARM_TOOLS.find((t) => t.id === arm.tool)!.maxMass * gravity;
    if (
      suction ? !vacuum : arm.tool !== 'gripper' || (previousGap !== undefined && gap > previousGap)
    )
      dropped = undefined;
    let grasp: Grip = dropped ?? { massKg: 0, forceN: 0, requiredN: 0, overload: false };
    const candidates: RoboticsWorldState['bodies'] =
      spatial && state.balls.length && arm.tool === 'gripper'
        ? [
            ...(state.bodies ?? []),
            ...state.balls.map((ball) => ({
              ...ball,
              headingRadians: ball.headingRadians ?? 0,
              angularVelocityRadiansPerSecond: ball.spatial?.spin[2] ?? 0,
            })),
          ]
        : state.bodies;
    const vertical = tcp.clone().set(0, 1, 0).applyQuaternion(toolRotation).y;
    const bodies = candidates?.map((body) => {
      const shape = items.get(body.id);
      if (!shape || ('kind' in shape && shape.kind === 'box' && shape.fixed)) return body;
      const ball = !('kind' in shape);
      const rotation = body.spatial?.rotation ?? bodyRotation(shape, body.headingRadians);
      const face = ball
        ? {
            height: 2 * shape.radiusMeters,
            width: 2 * shape.radiusMeters,
            depth: 2 * shape.radiusMeters,
            flat: true,
            heading: 0,
          }
        : graspSurface(shape, rotation);
      const z = body.spatial
        ? body.spatial.centerZMeters - face.height / 2
        : (body.elevationMeters ?? shape.baseHeightMeters ?? 0);
      const c = Math.cos(face.heading),
        s = Math.sin(face.heading);
      const dx = body.xMeters - px,
        dy = body.yMeters - py;
      const contact =
        arm.tool === 'gripper' &&
        !held &&
        !unloading &&
        !dropped &&
        previousGap !== undefined &&
        (gap < previousGap || missed === body.id) &&
        vertical > 0.99
          ? jawContact(shape, face, body.xMeters, body.yMeters, px, py, yaw, tcp.y, z)
          : undefined;
      const friction = shape.contactFrictionCoefficient ?? 0.3;
      const rate = surfaceRate[shape.appearance?.material ?? 'plastic'];
      const span = held?.id === body.id ? held.opening : (contact?.span ?? 0);
      const pads = span ? squeeze(span, gap, rate) : undefined;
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
          : 2 * (pads?.clampN ?? 0) * friction,
      );
      const weight = shape.massKg * gravity;
      const closing =
        contact &&
        previousGap !== undefined &&
        gap < previousGap &&
        gap <= span + 1e-9 &&
        previousGap >= span - 1e-9;
      const failedContact = contact && missed === body.id && gap <= span + 1e-9;
      const sealed =
        vacuum &&
        !ball &&
        !held &&
        face.flat &&
        vertical > 0.999 &&
        Math.abs(tcp.y - z - face.height) <= 0.002 &&
        canSeal(shape, face, dx, dy, rotation, legacy.has(body.id));
      if (!held && !dropped && (sealed || closing || failedContact)) {
        const overload = weight > support;
        missed = overload ? body.id : undefined;
        grasp = {
          massKg: shape.massKg,
          forceN: support,
          requiredN: weight,
          overload,
          ...pads,
        };
        if (!overload)
          held = {
            id: body.id,
            tool: arm.tool,
            opening: span,
            // Pad shear and the flexible suction skirt act in series with
            // the object surface. Static sag under gravity is mg/k.
            stiffness: 1 / (1 / (suction ? 1500 : 2400) + 1 / rate),
            ...(contact ? { points: contact.points } : {}),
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
                (shear * support) / Math.max(1e-8, vacuumForce * friction),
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
              ...pads,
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
          const releasing = !suction && previousGap !== undefined && gap > previousGap;
          if (spatial && !suction) unloading = { id: body.id, span: held.opening };
          if (!releasing || blocked)
            dropped = grasp = { massKg: shape.massKg, forceN: support, requiredN, overload: true };
        }
        held = undefined;
        previousTarget = undefined;
      }
      if (spatial || ball || !falling.has(body.id) || !dt) return body;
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
    const hand =
      goal && held
        ? {
            id: goal.id,
            x: goal.xMeters,
            y: goal.yMeters,
            z: (goal.elevationMeters ?? 0) + held.height / 2,
            angle: goal.headingRadians,
            force: grip.forceN,
            contact: {
              x: px,
              y: py,
              z: (goal.elevationMeters ?? 0) + held.height,
              axis: yaw,
              span: held.opening,
              stiffness: held.stiffness,
              ...(held.points ? { points: held.points } : {}),
              cup: suction,
            },
          }
        : undefined;
    const frame = toolRotation
      .clone()
      .setFromAxisAngle(tcp.clone().set(0, 0, 1), a)
      .multiply(toolRotation.clone().set(0.5, -0.5, -0.5, 0.5));
    // Compression is internal to the elastic contact, while the collision
    // mesh stays rigid. Keep the solver's pad faces at the undeformed skin
    // to avoid a spurious impulse when pad collisions resume on release.
    const contactOpening =
      grip.opening === undefined
        ? unloading
          ? (unloading.span - 0.006) / 0.06
          : undefined
        : grip.opening + (grip.compressionMeters ?? 0) / 0.06;
    // At exact tangency solver roundoff can produce a new static friction
    // constraint on the first free step. Leave 0.05 mm per side on the
    // rigid proxy while elastic contact accounts for the real compression.
    const clearance = grip.id || unloading ? 0.0001 : 0;
    const visible =
      contactOpening === undefined
        ? pose
        : getManipulatorPose({
            manipulator: { ...arm, gripper: Math.min(1, contactOpening + clearance / 0.06) },
          });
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
      if (!hand.contact.cup) unloading = { id: hand.id, span: hand.contact.span };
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
    // A slipping load no longer follows the hand, but it can still block
    // the jaws. Project its current bounds into the tool frame. Permit the
    // servo to close as soon as the load clears the 58 × 18 mm pad strip.
    if (unloading && result) {
      const { id, span } = unloading;
      const load = result.bodies?.find((b) => b.id === id) ?? result.balls.find((b) => b.id === id);
      const shape = items.get(id);
      if (shape && load?.spatial) {
        const inverse = frame.clone().invert();
        const local = tcp
          .clone()
          .set(load.xMeters - px, load.yMeters - py, load.spatial.centerZMeters - tcp.y)
          .applyQuaternion(inverse);
        const half =
          'kind' in shape
            ? bodyExtents(
                shape,
                inverse.multiply(frame.clone().fromArray(load.spatial.rotation)).toArray(),
              )
            : { x: shape.radiusMeters, y: shape.radiusMeters, z: shape.radiusMeters };
        if (
          local.y + half.y <= 0 ||
          local.y - half.y >= 0.058 ||
          Math.abs(local.x) >= span / 2 + half.x ||
          Math.abs(local.z) >= halfPad + half.z
        )
          unloading = undefined;
        else if (dropped)
          grasp = {
            ...dropped,
            ...squeeze(span, gap, surfaceRate[shape.appearance?.material ?? 'plastic']),
          };
      } else unloading = undefined;
    }
    // The next command starts at the measured opening, not at a servo
    // target that the load prevented the pads from reaching.
    previousGap =
      arm.tool === 'gripper' ? 0.006 + 0.06 * (grasp.opening ?? arm.gripper) : undefined;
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
