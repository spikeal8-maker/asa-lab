import {
  basis,
  bodyExtents,
  fieldSurface,
  bodyRotation,
  graspSurface,
  type RoboticsBody,
  type RoboticsBall,
  type RoboticsObjectMaterial,
} from '@asa-lab/robotics/world-document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { legacySealedTop } from './studio-field-library';
import { drawingSurface, isRoboticsWorldV3 } from './world';
import { STUDIO_ARM_TOOLS, type StudioGripCalibration } from '@asa-lab/robotics/document';
import type { RoboticsWorldState } from './world';
import type { RoboticsProject } from './robotics-project';
import { getManipulatorLinks, getManipulatorPose, type ArmConfig } from './studio-arm-model.js';

// Contact detection uses the same tool centre as the drawing. The original
// tabletop integrator remains available for earlier project profiles.
const gravity = 9.81;
// Finger pads in studio-arm-model are 18 mm wide and extend 58 mm from
// the tool centre. The gearbox begins 55 mm above the fingertip.
const halfPad = 0.009;
export const defaultGrip: StudioGripCalibration = {
  lining: 'studio',
  jawForceN: 3,
  cup: 'studio',
  vacuumKPa: 8,
};
// Rogers PORON 4701-40, typical compressive stress at 25% deflection.
// Choose one available thickness per density, within the original jaw envelope.
// https://www.rogerscorp.com/Elastomeric-Material-Solutions/PORON-Industrial-Polyurethanes/PORON-4701-40
export const linings = {
  poron240: { density: 240, mm: 3.18, kPa: 41 },
  poron320: { density: 320, mm: 3.18, kPa: 76 },
  poron480: { density: 480, mm: 1, kPa: 173 },
} as const;
// Schmalz SGA 16 SI-55 N029, article 10.01.01.00452. Theoretical force
// on a smooth dry surface is 6.9 N at -600 mbar. Dmax(S) is 17.5 mm,
// Ds is 15 mm. The footprint, moment arm and effective area differ.
export const cups = {
  studio: { rim: 0.008, lever: 0.008, area: Math.PI * 0.008 ** 2, stroke: 0.002 },
  sga16: { rim: 0.0175 / 2, lever: 0.015 / 2, area: 6.9 / 60000, stroke: 0.002 },
};
type Patch = readonly [number, number, number];
type Contact = { span: number; bothAt: number; points: Patch[]; area: number };
type Face = ReturnType<typeof graspSurface>;

// Clip the footprint to the actual finger strip. A corner outside the
// strip cannot stop a finger, even when it is the widest point of the box.
function padEdges(face: Face, across: number, along: number, yaw: number, depth: number) {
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
  function edge(u: number, sign: number) {
    const points = ends.filter((p) => Math.abs(p.u - u) < 1e-9);
    // At the reference compression only the strip within one deflection
    // of this edge bears on the lining. Clip again for a rotated corner.
    const strip = ends.filter((p) => sign * (p.u - u) <= depth).map((p) => p.v);
    if (depth > 0) {
      for (const [i, p] of corners.entries()) {
        const q = corners[(i + 1) % 4]!;
        if (p.u === q.u) continue;
        const t = (u + sign * depth - p.u) / (q.u - p.u);
        if (t > 0 && t < 1) strip.push(p.v + t * (q.v - p.v));
      }
    }
    const width = Math.min(halfPad, Math.max(...strip)) - Math.max(-halfPad, Math.min(...strip));
    return { u, v: points.reduce((sum, p) => sum + p.v, 0) / points.length, width };
  }
  const projections = ends.map((p) => p.u);
  return [edge(Math.min(...projections), 1), edge(Math.max(...projections), -1)];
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
  depth: number,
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
  let area = 0;
  if (!ball && shape.kind === 'box') {
    edges = padEdges(face, across, along, yaw, depth);
    if (edges.length) area = (top - start) * Math.min(...edges.map((edge) => edge.width));
  } else {
    // A round load needs opposed normals across a diameter. Beyond the
    // pad ends both edges press on the same side and push the load away.
    if (Math.abs(along) > halfPad + 1e-9) return;
    edges = [-1, 1].map((side) => ({ u: across + side * shape.radiusMeters, v: along }));
    if (depth > 0) {
      const chord = Math.sqrt(depth * (2 * shape.radiusMeters - depth));
      const lo = Math.max(-chord, -halfPad - along);
      const hi = Math.min(chord, halfPad - along);
      if (!ball) area = (hi - lo) * (top - start);
      else {
        // Midpoint integration of the circular footprint clipped by the fingertip.
        const step = (hi - lo) / 32;
        for (let i = 0; i < 32; i++) {
          const height = Math.sqrt(Math.max(0, chord ** 2 - (lo + (i + 0.5) * step) ** 2));
          area += step * (height + Math.min(height, middle - tip));
        }
      }
    }
  }
  const [lo, hi] = edges;
  // At most a millimetre of compliance on either side. An off-centre
  // load must be pushed into place by the solver before both pads hold.
  if (!lo || !hi || Math.abs(lo.u + hi.u) > 0.002) return;
  const span = hi.u - lo.u;
  if (span < 0.006 || span > 0.066 || (depth > 0 && !(area > 0))) return;
  const points = edges.flatMap(({ u, v }) =>
    levels.map((z): Patch => [px + u * c - v * s, py + u * s + v * c, z]),
  );
  // With an eccentric load one jaw touches first. The other must
  // cross the nearer edge before opposed contact can carry weight.
  return { span, bothAt: span - Math.abs(hi.u + lo.u), points, area };
}

function canSeal(
  shape: RoboticsBody,
  face: Face,
  position: Patch,
  up: Patch,
  rotation: ReturnType<typeof bodyRotation>,
  legacyTop: boolean,
  cup: (typeof cups)[keyof typeof cups],
) {
  const finish = shape.appearance;
  const prepared = finish?.suctionSurface === 'sealed-top' || legacyTop;
  if (
    finish?.suctionSurface === 'porous' ||
    (!prepared && finish && ['foam', 'felt', 'wood', 'paper'].includes(finish.material))
  )
    return false;
  const axes = basis(rotation);
  // A seal needs the whole rim on one flat face. Turning a treated
  // cube on its side exposes untreated foam.
  const top = axes.findIndex((axis) => Math.abs(axis[2]) > 0.999);
  if (top < 0 || (prepared && axes[2][2] < 0.999)) return false;
  const normal = axes[top]!;
  const dot = (a: Patch, b: Patch) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const sign = Math.sign(normal[2]);
  const alignment = sign * dot(normal, up);
  const clearance = sign * dot(normal, position) - face.height / 2;
  // The entire rim must reach the face, even when the lip or the box
  // tilts. Stroke is available only in compression after contact.
  // 10 nm covers the six-decimal joint targets in saved lessons.
  const rise = cup.rim * Math.sqrt(Math.max(0, 1 - alignment ** 2));
  if (clearance + rise > 1e-8 || clearance - rise < -cup.stroke * alignment - 1e-8) return false;
  const coordinate = (axis: Patch) => dot(position, axis) - (clearance * dot(up, axis)) / alignment;
  const x = coordinate(axes[(top + 1) % 3]!);
  const y = coordinate(axes[(top + 2) % 3]!);
  // Circumscribed radius of the lip projected along the cup axis.
  const rim = cup.rim / alignment;
  const usable = prepared ? 0.94 : 1;
  return shape.kind === 'can'
    ? Math.hypot(x, y) + rim <= shape.radiusMeters
    : Math.abs(x) + rim <= (face.width * usable) / 2 &&
        Math.abs(y) + rim <= (face.depth * usable) / 2;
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
function squeeze(
  span: number,
  gap: number,
  rate: number,
  area: number,
  profile: StudioGripCalibration,
) {
  // Use the secant to the specified 25% point, with no extrapolation
  // beyond that force. Both linings and the load compress in series.
  const lining = profile.lining === 'studio' ? undefined : linings[profile.lining];
  const force25 = lining ? lining.kPa * 1000 * area : Infinity;
  const padRate = lining ? force25 / ((0.25 * lining.mm) / 1000) : 12000;
  const maxClamp = Math.min(profile.jawForceN, force25);
  const stiffness = 1 / (2 / padRate + 1 / rate);
  const compressionMeters = Math.max(
    0,
    Math.min(span - gap < 1e-10 ? 0 : span - gap, span - 0.006, span * 0.1, maxClamp / stiffness),
  );
  const clampN = Math.min(maxClamp, stiffness * compressionMeters);
  return {
    clampN,
    compressionMeters,
    opening: Math.max(0, (span - compressionMeters - 0.006) / 0.06),
  };
}

type Grip = NonNullable<RoboticsWorldState['grasp']>;
export function armTable({ world, studioAssembly }: RoboticsProject) {
  const profile = studioAssembly?.gripCalibration ?? defaultGrip;
  const depth = profile.lining === 'studio' ? 0 : (linings[profile.lining].mm * 0.25) / 1000;
  const cup = cups[profile.cup];
  const vacuumForce = profile.vacuumKPa * 1000 * cup.area;
  const floorGrip = fieldSurface(
    world.field.surface ?? 'wood',
    world.field.surfaceTuning,
  ).gripMultiplier;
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
        bothAt: number;
        area: number;
        stiffness: number;
        points?: Patch[];
        dx: number;
        dy: number;
        dz: number;
        heading: number;
        height: number;
        gripYaw: number;
        centreInTool?: Patch;
        ax: number;
        ay: number;
        az: number;
      }
    | undefined;
  let previousTarget:
    { x: number; y: number; z: number; vx: number; vy: number; vz: number } | undefined;
  const falling = new Map<string, number>();
  // Only link transforms can be reused while a program waits. The bodies,
  // contacts, grip pressure and joint reactions are still solved every tick.
  type Geometry = NonNullable<Parameters<ReturnType<typeof createSpatialPhysics>['step']>[3]>;
  let cachedLinks: { key: string; parts: Geometry } | undefined;
  let previousGap: number | undefined;
  let unloading: { id: string; span: number; bothAt: number; area: number } | undefined;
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
    const frame = toolRotation
      .clone()
      .setFromAxisAngle(tcp.clone().set(0, 0, 1), a)
      .multiply(toolRotation.clone().set(0.5, -0.5, -0.5, 0.5));
    const toolInWorld = frame.clone().multiply(toolRotation);
    const lateral = tcp.clone().set(1, 0, 0).applyQuaternion(toolRotation);
    const yaw = a + Math.atan2(-lateral.x, -lateral.z);
    const suction = arm.tool === 'suction';
    const vacuum = suction && arm.toolActive && vacuumForce > 0;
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
    const axis = tcp.clone().set(0, 1, 0).applyQuaternion(toolRotation);
    const vertical = axis.y;
    const up: Patch = [
      -axis.z * Math.cos(a) + axis.x * Math.sin(a),
      -axis.z * Math.sin(a) - axis.x * Math.cos(a),
      vertical,
    ];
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
          ? jawContact(shape, face, body.xMeters, body.yMeters, px, py, yaw, tcp.y, z, depth)
          : undefined;
      const friction = shape.contactFrictionCoefficient ?? 0.3;
      const rate = surfaceRate[shape.appearance?.material ?? 'plastic'];
      const span = held?.id === body.id ? held.opening : (contact?.span ?? 0);
      const area = held?.id === body.id ? held.area : (contact?.area ?? 0);
      const bothAt = held?.id === body.id ? held.bothAt : (contact?.bothAt ?? 0);
      // The first jaw takes up the offset before the second can carry a load.
      // Count only paired compression, including as the jaws reopen.
      const pads = span ? squeeze(bothAt, gap, rate, area, profile) : undefined;
      const opposed = pads && gap <= bothAt + 1e-9;
      // A cup must support both the normal load and its overturning
      // moment about the rim. The lever is fixed at first contact.
      const eccentricity = held?.id === body.id ? Math.hypot(held.dx, held.dy) : Math.hypot(dx, dy);
      const support = Math.min(
        rating,
        suction
          ? (vacuumForce * cup.lever) / (cup.lever + eccentricity)
          : opposed
            ? 2 * pads.clampN * friction
            : 0,
      );
      const weight = shape.massKg * gravity;
      const closing =
        contact &&
        opposed &&
        previousGap !== undefined &&
        gap < previousGap &&
        previousGap >= contact.bothAt - 1e-9;
      const failedContact = contact && opposed && missed === body.id;
      const sealed =
        vacuum &&
        !ball &&
        !held &&
        face.flat &&
        vertical > 0.999 &&
        canSeal(
          shape,
          face,
          // A resting body can sink slightly into the floor in the solver.
          [-dx, -dy, tcp.y - Math.max(bodyExtents(shape, rotation).z, z + face.height / 2)],
          up,
          rotation,
          legacy.has(body.id),
          cup,
        );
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
            bothAt,
            area,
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
            // The payload centre sweeps an arc as the wrist tilts.
            // Retain the measured offset in the same frame as the finger meshes.
            ...(spatial
              ? {
                  centreInTool: tcp
                    .clone()
                    .set(dx, dy, z + face.height / 2 - tcp.y)
                    .applyQuaternion(toolInWorld.clone().invert())
                    .toArray(),
                }
              : {}),
            ax: 0,
            ay: 0,
            az: 0,
          };
      }
      if (held?.id === body.id) {
        if (held.tool === arm.tool && (suction ? vacuum : gap <= held.opening + 0.0001)) {
          const turn = yaw - held.gripYaw;
          const offset = held.centreInTool
            ? tcp.clone().fromArray(held.centreInTool).applyQuaternion(toolInWorld)
            : undefined;
          const nx = px + (offset?.x ?? held.dx * Math.cos(turn) - held.dy * Math.sin(turn));
          const ny = py + (offset?.y ?? held.dx * Math.sin(turn) + held.dy * Math.cos(turn));
          // The spatial solver enforces the ground and support contacts.
          // Keep the pickup height as the reference when the top face changes.
          const nz = offset ? tcp.y + offset.z - held.height / 2 : Math.max(0, tcp.y + held.dz);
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
          const along = held.ax * up[0] + held.ay * up[1] + (gravity + held.az) * up[2];
          const shear =
            shape.massKg *
            Math.hypot(
              held.ax - along * up[0],
              held.ay - along * up[1],
              gravity + held.az - along * up[2],
            );
          const normal = shape.massKg * along;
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
              previousTarget.z + held.height / 2 - (z + face.height / 2),
            ) > 0.014;
          if ((suction || opposed) && requiredN <= support && !blocked) {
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
          if (spatial && !suction)
            unloading = { id: body.id, span: held.opening, bothAt: held.bothAt, area };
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
          const factor = Math.max(
            0,
            1 - (floorGrip * shape.slidingFrictionCoefficient * gravity * dt) / slip,
          );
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
    const writing = arm.tool === 'pen' && arm.toolActive;
    // Cast from just above the compliant tip. This keeps the lower sheet
    // accessible under a bridge and never paints through a solid incline.
    const tip = tcp.y + 0.0061;
    const paper = writing && spatial && tip > 0 ? drawingSurface(world, px, py, tip) : 0;
    const gapToSurface = tcp.y - paper;
    if (writing && gapToSurface <= 0.003 && gapToSurface >= -0.006) {
      const last = trail.at(-1);
      if (!onPaper || !last || Math.hypot(last.xMeters - px, last.yMeters - py) > 0.0005)
        trail = [
          ...trail.slice(-799),
          {
            xMeters: px,
            yMeters: py,
            headingRadians: 0,
            surfaceZMeters: paper,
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
            rotation: toolInWorld.toArray(),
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
    const opening =
      contactOpening === undefined ? arm.gripper : Math.min(1, contactOpening + clearance / 0.06);
    let parts: Geometry = [];
    if (spatial && dt) {
      const key = [
        arm.kind,
        arm.profile,
        arm.tool,
        arm.sensors.distance,
        arm.sensors.color,
        x,
        y,
        a,
        opening,
        ...arm.angles,
      ].join('/');
      if (cachedLinks?.key === key) parts = cachedLinks.parts;
      else {
        const visible =
          opening === arm.gripper
            ? pose
            : getManipulatorPose({ manipulator: { ...arm, gripper: opening } });
        parts = getManipulatorLinks({ manipulator: arm }, visible).map((part) => {
          const [u, v, w] = part.center;
          return {
            id: part.id,
            solids:
              part.style === 'suction-cup'
                ? part.solids.map((s) => ({
                    ...s,
                    size: [cup.rim * 2, s.size[1], cup.rim * 2] as const,
                  }))
                : part.solids,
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
          };
        });
        cachedLinks = { key, parts };
      }
    }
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
      const pitch = up.clone().set(-1, 0, 0).applyQuaternion(pose.rotation).applyQuaternion(frame);
      const roll = up.clone().set(0, 1, 0).applyQuaternion(toolInWorld);
      const rodOffset = up.clone().multiplyScalar(pose.dimensions.parallelSeparation);
      for (const { part: key, point, force } of contacts) {
        const part = key.split(':', 1)[0]!;
        if (part === 'arm-base') continue;
        const p = base.clone().fromArray(point),
          f = base.clone().fromArray(force);
        const moment = (origin: typeof p, axis: typeof p) =>
          p.clone().sub(origin).cross(f).dot(axis);
        reaction[0]! += moment(base, up);
        if (/^arm-(turret|shoulder|axis-shoulder|coupler-base)/.test(part)) continue;

        // A tie rod rotates around the upper pin of its four-bar. The
        // couplers themselves translate without rotating on a parallel arm.
        const upper = part === 'arm-upper' || part.startsWith('arm-parallel-upper');
        const elbowPart = /^arm-(elbow|axis-elbow|coupler-elbow)/.test(part);
        const fore = part === 'arm-fore' || part.startsWith('arm-parallel-fore');
        const wristPart = /^arm-(wrist$|axis-wrist|coupler-wrist)/.test(part);
        if (part.startsWith('arm-parallel-')) p.sub(rodOffset);
        reaction[1]! += moment(parallel && !upper ? p.clone().sub(elbow).add(base) : base, pitch);
        if (upper || elbowPart) continue;
        reaction[2]! += moment(parallel && !fore ? p.clone().sub(wrist).add(elbow) : elbow, pitch);
        if (fore || wristPart) continue;
        if (!parallel) reaction[3]! -= moment(wrist, pitch);
        if (!/^arm-wrist-(yoke|roll)/.test(part))
          reaction[reaction.length - 1]! += moment(wrist, roll);
      }
    }
    // A blocked part can slip out while the programmed TCP continues.
    // Release the constraints before the next substep and require reopening.
    if (hand && spatial?.releaseIfSeparated()) {
      if (!hand.contact.cup && held)
        unloading = { id: hand.id, span: hand.contact.span, bothAt: held.bothAt, area: held.area };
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
            ...squeeze(
              unloading.bothAt,
              gap,
              surfaceRate[shape.appearance?.material ?? 'plastic'],
              unloading.area,
              profile,
            ),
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
