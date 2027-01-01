import type { DrivePoint } from './studio-calibration.js';
import { Body, Box, Cylinder, Quaternion, Sphere, Vec3, type Shape, type World } from 'cannon-es';
import { createStudioAxle, type StudioChassis, type WheelSample } from './studio-actuators.js';
import { assemblyInertia, chassisFrameHeight, type DriveAssembly } from './studio-dynamics.js';
import { usesAssemblyMass } from './world-document.js';
import { roadFrame } from './world-terrain.js';
import { warehouseParts, liftTravel, openGap } from './studio-warehouse-lift.js';
import { forkBarRadius, forkPad, forkPivot } from './studio-fork.js';
import { fieldSurface, type RoboticsWorldV3Document } from './world-document.js';

export const FORK_GROUP = 2;
const v = (x = 0, y = 0, z = 0) => new Vec3(x, y, z);
const Z = v(0, 0, 1);
const pitch = (angle: number) => new Quaternion().setFromAxisAngle(v(0, 1), angle);
const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
const slipThreshold = 1e-4;

// The document and CAD are positioned at the drive axle. The physical
// origin is behind it, inside the support triangle. All lengths are SI.
// Chassis envelopes follow the constructor datums and the 45544 GLB.
// Mass distribution and rolling losses are estimates, not measured CAD mass.
export function buildDrive(
  source: RoboticsWorldV3Document,
  model: StudioChassis | undefined,
  engine: World,
  material: Body['material'],
  assembly?: DriveAssembly,
  point?: DrivePoint,
  ev3S2 = true,
) {
  const { robot, physics, initialPose: p, field } = source;
  const road = fieldSurface(field.surface, field.surfaceTuning);
  const friction = point?.grip ?? physics.tireFrictionCoefficient * road.gripMultiplier;
  const radial = (point?.radialNPerMm ?? 18) * 1000;
  const radius = robot.wheelRadiusMeters,
    track = robot.wheelTrackMeters,
    width = robot.wheelWidthMeters;
  const length = robot.bodyLengthMeters,
    span = robot.bodyWidthMeters;
  const round = model === 'round',
    ev3 = model === 'ev3';
  const casterX = ev3 ? 0.104 : round ? 0.06 : length * 0.435;
  const casterRadius = Math.min(radius * 0.45, ev3 ? 0.009 : 0.0105);
  const eccentric = casterX * (ev3 ? 0.32 : 0.27);
  const halfZ = chassisFrameHeight(radius);
  const center = assembly?.center ?? { x: -eccentric, y: 0, z: halfZ };
  // Cannon integrates the centre of mass. Documents and renderers continue
  // to track the axle reference frame, even when pitch or roll changes.
  const axle = v(-center.x, -center.y, halfZ - center.z);
  const initial = roadFrame(field.obstacles, p, halfZ);
  const heading = new Quaternion(...initial.rotation);
  // A quaternion rotation can put an exactly tangent roller one ulp above
  // the plane. Start contacts consistently across headings and load offsets.
  // Fittings shift the centre of mass even on pre-calibration builds.
  // Leave the original legacy chassis without custom hardware unchanged.
  const touch =
    assembly &&
    ((point && !point.legacy) || assembly.elements.some((item) => item.slot.startsWith('m3-')))
      ? 1e-12
      : 0;
  const position = v(p.xMeters, p.yMeters, initial.centerZMeters - touch).vsub(heading.vmult(axle));
  const chassis = new Body({
    mass: assembly && usesAssemblyMass(physics) ? assembly.mass : physics.robotMassKg,
    position,
    quaternion: heading,
    allowSleep: false,
    linearDamping: 0.02,
    angularDamping: 0.05,
    ...(material ? { material } : {}),
  });
  const local = (x: number, y: number, z: number) => v(x - center.x, y - center.y, z - center.z);
  function add(shape: Shape, x: number, y: number, z: number, rotation?: Quaternion) {
    chassis.addShape(shape, local(x, y, z), rotation);
    return shape;
  }
  const box = (x: number, y: number, z: number, l: number, w: number, h: number) =>
    add(new Box(v(l / 2, w / 2, h / 2)), x, y, z);
  const capAxis = new Quaternion().setFromAxisAngle(v(1), Math.PI / 2);
  if (assembly) {
    // An edited M3 can project through the wheel plane. Do not start a
    // deeply penetrating body and turn the constraint impulse into a launch.
    for (const item of assembly.elements) {
      if (
        item.slot.startsWith('m3-') &&
        item.contacts?.some((part) => part.z - part.height / 2 < -1e-8)
      )
        throw Error(
          'Крепёж ' +
            item.slot +
            ' выступает ниже колёс. Поднимите его или выберите более короткую деталь.',
        );
    }
    for (const part of assembly.elements.flatMap((e) => e.contacts ?? [e])) {
      if (!part.surface) continue;
      if (part.surface === 'hex') {
        // With the cylinder axis turned upright the first corner lies on
        // the lateral axis, like the constructor's M3 spacers and nuts.
        const r = part.width / 2;
        add(new Cylinder(r, r, part.height, 6), part.x, part.y, part.z, capAxis);
      } else if (part.surface === 'disc') {
        const r = Math.min(part.length, part.width) / 2;
        add(new Cylinder(r, r, part.height, 32), part.x, part.y, part.z, capAxis);
      } else if (part.surface === 'barrel') {
        // Cannon cylinders point along Y. Sonar transducers face local X.
        const r = part.width / 2;
        add(
          new Cylinder(r, r, part.length, 20),
          part.x,
          part.y,
          part.z,
          new Quaternion().setFromAxisAngle(Z, part.yaw - Math.PI / 2),
        );
      } else {
        add(
          new Box(v(part.length / 2, part.width / 2, part.height / 2)),
          part.x,
          part.y,
          part.z,
          new Quaternion().setFromAxisAngle(Z, part.yaw),
        );
      }
    }
  } else if (ev3) {
    // Axle-frame sections of the 45544 GLB, in mm including caster pitch.
    // Keep the tunnel between the two drive motors and the clearance to
    // either side of the rear ball. Neither belongs to the EV3 brick.
    const section = (x0: number, x1: number, y: number, w: number, z0: number, z1: number) =>
      box(
        (x0 + x1) / 2000,
        y / 1000,
        (z0 + z1) / 2000,
        (x1 - x0) / 1000,
        w / 1000,
        (z1 - z0) / 1000,
      );
    section(-115, -92, 0, 23, 21, 29);
    section(-94, -83, 0, 40, 22, 57);
    section(-52, -44, 0, 24, 23, 35);
    section(-89.5, 20, 0, 62, 80, 116);
    section(-77, 21, 0, 61, 116, 121);
    section(-42, 4, 0, 29, 50, 80);
    section(4, 35, 0, 40, 49, 80);
    section(35, 44, 0, 23, 57.5, 80.5);
    for (const side of [-1, 1]) {
      section(-92, -44, side * 27, 34, 22, 54);
      section(-44, -11, side * 26, 22, 24, 53);
      section(-10, 10, side * 24, 24, 16.3, 41);
      section(-36, 20, side * 39, 10, 48, 56);
      section(-85, -46, side * 25, 38, 54, 65);
      section(-93, -76, side * 25, 16, 54, 80);
      section(-69, 0, side * 33.5, 5, 83, 116);
      section(-5, 1, side * 40, 8, 56, 119);
      section(-4, 4, side * 45, 12, 16.3, 39);
      section(12, 20, side * 35, 18, 37, 55);
      section(20, 34, side * 40, 8, 33, 45);
      section(33, 62, side * 40, 8, 24, 31.5);
    }
    // S4. Only the narrow central bracket descends below the barrels.
    // Its approach tangent passes through (34.72, 9.67) mm.
    section(13, 37, 0, 24, 18, 48);
    section(20, 36, 0, 54, 39, 44);
    section(37, 56.5, 0, 55, 20.5, 39);
    section(39, 57, 0, 39, 17.6, 20.5);
    section(56.5, 60.6, 0, 43, 21, 39);
    section(14, 33, 0, 8, 9.35, 18);
    section(33, 34.72, 0, 8, 9.67, 18);
    section(34.72, 36.7, 0, 8, 10.8, 18);
    // The 12 mm radius gear and the fork axle occupy the pivot,
    // not the open space between the two prongs.
    add(new Cylinder(0.012, 0.012, 0.0068, 24), forkPivot.x, 0.0034, forkPivot.z);
    add(new Cylinder(0.0036, 0.0036, 0.076, 16), forkPivot.x, 0, forkPivot.z);
    for (const side of [-1, 1])
      add(new Cylinder(0.0036, 0.0036, 0.002, 16), 0, (side * (track + width)) / 2, radius);
    for (const side of ev3S2 ? [-1, 1] : [-1]) {
      // S3 (right) and optional S2 (left). The black nose protrudes
      // ahead of the optical face. The outer bracket is much narrower.
      section(32, 54, side * 59, 20, 15.2, 54);
      section(36, 50, side * 59, 24, 20, 51);
      section(54, 62.5, side * 59, 9, 26, 54.5);
      section(54, 71.5, side * 55, 8, 26.4, 33.6);
      section(58, 62, side * 64, 8, 28, 36);
    }
  } else {
    const deck = radius * 1.62;
    if (round) {
      const r = Math.min(length, span) / 2;
      for (const z of [deck, deck + 0.031]) add(new Cylinder(r, r, 0.004, 32), 0, 0, z, capAxis);
    } else {
      for (const z of [deck, deck + 0.04]) box(0, 0, z, length, span * 0.93, 0.004);
    }
    const inside = Math.max(0.016, Math.min(track - width, span * 0.72));
    box(-length * 0.09, 0, radius, length * 0.51, inside, radius * 0.79);
    box(-length * 0.06, 0, deck + 0.016, length * 0.58, span * 0.53, 0.028);
    const angle = robot.sensorHeadingRadians;
    add(
      new Box(v(0.0125, 0.022, 0.01)),
      robot.sensorForwardMeters - 0.0125 * Math.cos(angle),
      robot.sensorLateralMeters - 0.0125 * Math.sin(angle),
      deck + 0.023,
      new Quaternion().setFromAxisAngle(Z, angle),
    );
  }
  const offsets = assembly?.axleOffsets ?? [0];
  // The GLB's 30 mm wheel width includes an outboard 2 mm hub cap.
  const tyreWidth = ev3 ? width - 0.002 : width;
  const wheels = offsets.flatMap((x) =>
    [1, -1].map((side) => ({
      side,
      // A crowned tread bears on its centre. Separate shoulders resolve kerbs
      // and side impacts without a spurious left/right force split on a plane.
      tread: add(
        new Sphere(Math.min(tyreWidth / 2, radius)),
        x,
        (side * track) / 2,
        Math.min(tyreWidth / 2, radius),
      ),
      shape: add(
        new Cylinder(radius * 0.985, radius * 0.985, tyreWidth, 32),
        x,
        (side * track) / 2,
        radius,
      ),
      hub: local(x, (side * track) / 2, radius),
      motor: model
        ? createStudioAxle(
            model,
            source,
            assembly?.wheelInertia[side === 1 ? 0 : 1],
            side,
            assembly?.motorSupplyVolt,
            chassis.mass / (2 * offsets.length),
            point,
          )
        : undefined,
      load: 0,
      traction: 0,
      force: 0,
      contact: false,
      lateralForce: 0,
      lateralSliding: false,
      deflection: 0,
      compression: 0,
      surfaceSpeed: 0,
      longitudinalSlip: 0,
    })),
  );
  let caster: Shape | undefined;
  if (assembly?.caster) {
    const c = assembly.caster;
    caster = add(new Sphere(c.radius), c.x, c.y, c.z + c.radius);
    const top = assembly.elements.find((p) => p.surface)?.z ?? halfZ;
    if (
      top > c.z + c.radius &&
      !assembly.elements.some((e) => e.slot === 'caster' && e.contacts?.length)
    )
      box(c.x, c.y, (top + c.z + c.radius) / 2, 0.014, 0.014, top - c.z - c.radius);
  } else if (!assembly) {
    caster = add(new Sphere(casterRadius), -casterX, 0, casterRadius);
    box(-casterX, 0, (casterRadius + halfZ) / 2, 0.014, 0.014, halfZ - casterRadius);
  }
  const fork: { index: number; x: number; y: number; z: number; turn: Quaternion }[] = [];
  if (ev3) {
    // The thin cross axle spans the 34 mm gap only at the very tip.
    // It can push a narrow load but is not one of the two grip pads.
    fork.push({ index: chassis.shapes.length, x: forkPad.x, y: 0, z: forkPad.z, turn: pitch(0) });
    box(
      0,
      0,
      0.05,
      2 * forkBarRadius,
      2 * forkPad.y - forkPad.width,
      2 * forkBarRadius,
    ).collisionFilterGroup = FORK_GROUP;
    for (const side of [-1, 1]) {
      // The Technic liftarm bends at 45°. Filling the bend with one box
      // makes a shelf under the parked fork that can lift the drive axle
      // clear of the road when the nose meets a 60 mm cube.
      for (const [x, y, z, l, w, h, angle = 0] of [
        [-0.0004, 0.032, -0.007, 0.0075, 0.008, 0.022],
        [0.0076, 0.032, -0.0235, 0.022, 0.008, 0.0075, Math.PI / 4 - 0.029],
        [0.0383, 0.032, -0.0309, 0.0462, 0.008, 0.0074, -0.029],
        [forkPad.x, forkPad.y, forkPad.z, forkPad.length, forkPad.width, forkPad.height],
      ] as const) {
        fork.push({ index: chassis.shapes.length, x, y: y * side, z, turn: pitch(angle) });
        box(0, 0, 0.05, l, w, h).collisionFilterGroup = FORK_GROUP;
      }
    }
  }
  const carriage = assembly?.liftKit
    ? warehouseParts(assembly.model)
        .filter((part) => part.moving)
        .map((part) => {
          const index = chassis.shapes.length;
          const shape = box(part.x, part.y, part.z, part.length, part.width, part.height);
          if (part.side) shape.collisionFilterGroup = FORK_GROUP;
          return { index, part };
        })
    : [];
  // The predictive probe contains just the moving links. Its transforms
  // are independent so clearance checks never modify the live chassis.
  const forkProbe = fork.length ? new Body({ mass: 1 }) : undefined;
  if (forkProbe)
    for (const { index } of fork) {
      const link = chassis.shapes[index]!;
      if (link instanceof Box) forkProbe.addShape(new Box(link.halfExtents));
    }
  function updateFork(degrees: number, body = chassis, gap = openGap) {
    for (const { index, part } of carriage) {
      const cross = part.side ? (part.side * (gap + part.width)) / 2 : part.y;
      body.shapeOffsets[index]!.copy(local(part.x, cross, part.z + liftTravel(degrees)));
    }
    const q = pitch((-degrees * Math.PI) / 180);
    for (const [i, part] of fork.entries()) {
      const index = body === forkProbe ? i : part.index;
      body.shapeOffsets[index]!.copy(
        local(forkPivot.x, 0, forkPivot.z).vadd(q.vmult(v(part.x, part.y, part.z))),
      );
      q.mult(part.turn, body.shapeOrientations[index]!);
    }
    if (fork.length || carriage.length) {
      body.updateBoundingRadius();
      body.aabbNeedsUpdate = true;
    }
  }
  updateFork(105);
  chassis.updateMassProperties();
  if (assembly) {
    const I = assemblyInertia(assembly, chassis.mass);
    if (Math.min(I.x, I.y, I.z) > 0) {
      chassis.inertia.set(I.x, I.y, I.z);
      chassis.invInertia.set(1 / I.x, 1 / I.y, 1 / I.z);
      chassis.updateInertiaWorld(true);
    }
  }
  engine.addBody(chassis);
  const velocity = (b: Body, point: Vec3) => b.getVelocityAtWorldPoint(point, v());
  const frame = () => chassis.pointToWorldFrame(axle);
  const rolling = new Set<Shape>(wheels.flatMap((wheel) => [wheel.tread, wheel.shape]));
  if (caster) rolling.add(caster);
  const rollingSupport = (normal: Vec3, up: Vec3) =>
    up.z > 0.3 && normal.z >= 0.3 && normal.dot(up) >= 0.45;
  const speed = (wheel: (typeof wheels)[number]) =>
    velocity(chassis, chassis.pointToWorldFrame(wheel.hub)).dot(chassis.vectorToWorldFrame(v(1))) -
    wheel.surfaceSpeed;
  let casterLoad = 0;
  function actuate(left: number, right: number, dt: number) {
    const up = chassis.vectorToWorldFrame(Z);
    const axleAxis = chassis.vectorToWorldFrame(v(0, 1));
    // An unpowered caster also rolls. Its drag is shared by the motors,
    // separately from the driven normal loads that determine tyre grip.
    if (caster) {
      let support = 0;
      for (const c of engine.contacts) {
        if (!c.enabled || c.multiplier <= 0 || (c.si !== caster && c.sj !== caster)) continue;
        const n = c.bi === chassis ? c.ni.negate() : c.ni;
        if (rollingSupport(n, up)) support += c.multiplier;
      }
      casterLoad = support > 0 ? casterLoad + (support - casterLoad) * -Math.expm1(-dt / 0.009) : 0;
    }
    for (const wheel of wheels) {
      const supports: { body: Body; offset: Vec3; force: number }[] = [];
      const normal = v(),
        offset = v();
      let load = 0,
        compression = 0;
      for (const c of engine.contacts) {
        if (!c.enabled || c.multiplier <= 0) continue;
        // Narrowphase dispatch may reorder the shape pair independently
        // from the body pair (e.g. cylinder vs plane).
        if (
          c.si !== wheel.tread &&
          c.sj !== wheel.tread &&
          c.si !== wheel.shape &&
          c.sj !== wheel.shape
        )
          continue;
        const first = c.bi === chassis;
        const n = first ? c.ni.negate() : c.ni;
        if (!rollingSupport(n, up)) continue;
        // The soft tread overlaps the supporting plane under normal load.
        // Measure the actual contact depth, including the hard stop when
        // the recessed shoulder touches down.
        if (c.si === wheel.tread || c.sj === wheel.tread) {
          const delta = c.bi.position.vadd(c.ri).vsub(c.bj.position.vadd(c.rj));
          compression = Math.max(compression, delta.dot(c.ni));
        }
        const force = c.multiplier;
        load += force;
        normal.vadd(n.scale(force), normal);
        offset.vadd((first ? c.ri : c.rj).scale(force), offset);
        supports.push({ body: first ? c.bj : c.bi, offset: first ? c.ri : c.rj, force });
      }
      const contact = load > 1e-6;
      if (contact) {
        normal.normalize();
        offset.scale(1 / load, offset);
      } else {
        normal.copy(up);
        offset.copy(chassis.vectorToWorldFrame(wheel.hub));
      }
      const ahead = axleAxis.cross(normal);
      ahead.normalize();
      const lateral = normal.cross(ahead);
      const contactPoint = chassis.position.vadd(offset);
      const relative = velocity(chassis, contactPoint);
      // A tyre can straddle two bodies. Share the velocity and the opposite
      // reaction by normal load instead of selecting the last contact.
      const surface = v();
      if (contact)
        for (const patch of supports) {
          if (patch.body.type === Body.STATIC) continue;
          const at = chassis.position.vadd(patch.offset);
          surface.vadd(velocity(patch.body, at).scale(patch.force / load), surface);
        }
      wheel.surfaceSpeed = surface.dot(ahead);
      relative.vsub(surface, relative);
      const hub = relative.dot(ahead);
      // Filter the previous substep's normal impulses over the tyre's response
      // time. Contact loss cuts traction immediately, even with a spinning motor.
      wheel.load = contact
        ? wheel.contact
          ? wheel.load + (load - wheel.load) * -Math.expm1(-dt / 0.009)
          : load
        : 0;
      wheel.compression = contact ? compression : 0;
      wheel.contact = contact;
      const grip = wheel.load * friction;
      const sideSpeed = relative.dot(lateral);
      // A sliding tread opposes the combined slip vector. Reserving the
      // whole friction circle for a spinning shaft leaves no lateral grip
      // even as the tyre slides across the grade. Use the last observed
      // rim slip for this substep, keeping the static rolling law at rest.
      const longitudinalGrip =
        wheel.longitudinalSlip > slipThreshold && Math.abs(sideSpeed) > slipThreshold
          ? (grip * wheel.longitudinalSlip) / Math.hypot(wheel.longitudinalSlip, sideSpeed)
          : grip;
      const command = wheel.side > 0 ? left : right;
      const fx = wheel.motor
        ? wheel.motor.force(
            command,
            hub,
            longitudinalGrip,
            dt,
            contact ? wheel.load + casterLoad / wheels.length : 0,
          )
        : clamp(
            ((command - hub) * chassis.mass) / 0.24,
            Math.min(grip, physics.maxWheelForceNewton),
          );
      const remaining = Math.sqrt(Math.max(0, grip * grip - fx * fx));
      // Shear of the contact patch. Fresh tread relaxes the stored
      // deflection as it rolls. Sliding cannot build up additional shear.
      const mass = chassis.mass / wheels.length;
      // Estimated lateral stiffness (N/m), limited to 100 rad/s.
      // The contact half-length is sqrt(2 R d) for small deflection d.
      const k = Math.min(2200, mass * 100 ** 2);
      // On an edge the tyre shoulder may carry the entire load without
      // touching the central probe. Estimate its deflection from F/k for
      // lateral shear only. The reported tread depth stays geometric.
      const depth = wheel.compression || wheel.load / radial;
      const patch = Math.sqrt(2 * radius * depth);
      wheel.deflection =
        contact && patch > 0
          ? clamp(
              (wheel.deflection + dt * sideSpeed) / (1 + (dt * Math.abs(hub)) / patch),
              remaining / k,
            )
          : 0;
      const requested = -k * wheel.deflection - (sideSpeed * mass) / 0.0275;
      const fy = clamp(requested, remaining);
      wheel.lateralForce = fy;
      wheel.lateralSliding =
        contact && Math.abs(sideSpeed) > slipThreshold && Math.abs(requested) > remaining + 1e-8;
      // A loaded tread spans the wheel width. During yaw its two halves
      // scrub in opposite directions, even if the centre is rolling.
      // Use the mean absolute arm of a strip with uniform pressure.
      // The small creep speed regularises static friction on a rolling
      // tyre. The existing longitudinal and lateral forces have priority.
      if (contact && point && !point.legacy) {
        const reserve = Math.sqrt(Math.max(0, remaining ** 2 - fy ** 2));
        const arm = width / 4;
        // Only relative spin produces scrub. A common translation of both
        // contact surfaces must not release the turning resistance.
        const creep = 0.001;
        for (const support of supports) {
          const other = support.body;
          const spin = chassis.angularVelocity.dot(normal) - other.angularVelocity.dot(normal);
          const scrub = reserve * arm * Math.tanh((spin * arm) / creep) * (support.force / load);
          chassis.torque.addScaledVector(-scrub, normal, chassis.torque);
          if (other.mass > 0) other.torque.addScaledVector(scrub, normal, other.torque);
        }
      }
      wheel.traction = grip;
      wheel.force = fx;
      if (contact) {
        const force = ahead.scale(fx).vadd(lateral.scale(fy));
        chassis.applyForce(force, offset);
        for (const patch of supports) {
          if (patch.body.mass <= 0) continue;
          const at = chassis.position.vadd(patch.offset);
          patch.body.applyForce(force.scale(-patch.force / load), at.vsub(patch.body.position));
        }
      }
    }
  }
  function isRolling(c: World['contacts'][number], up: Vec3) {
    if (!rolling.has(c.si) && !rolling.has(c.sj)) return false;
    return rollingSupport(c.bi === chassis ? c.ni.negate() : c.ni, up);
  }
  function stop() {
    chassis.velocity.setZero();
    chassis.angularVelocity.setZero();
    chassis.force.setZero();
    chassis.torque.setZero();
    casterLoad = 0;
    for (const wheel of wheels) {
      wheel.motor?.stop();
      wheel.contact = wheel.lateralSliding = false;
      wheel.load = wheel.traction = wheel.force = wheel.surfaceSpeed = 0;
      wheel.lateralForce = wheel.deflection = wheel.compression = 0;
      wheel.longitudinalSlip = 0;
    }
  }
  function sampleWheel(index: number, dt: number): WheelSample {
    const wheel = wheels[index]!;
    // Compare rim and hub velocities at the same end of the substep.
    const hubSpeed = speed(wheel);
    const sample = wheel.motor!.observe(hubSpeed, dt);
    const slipMetersPerSecond = ((sample.rpm * Math.PI) / 30) * radius - hubSpeed;
    wheel.longitudinalSlip = wheel.contact && sample.slipping ? Math.abs(slipMetersPerSecond) : 0;
    return {
      ...sample,
      contact: wheel.contact,
      loadN: wheel.load,
      compressionMeters: wheel.compression,
      lateralForceN: wheel.lateralForce,
      lateralSliding: wheel.lateralSliding,
      tractionN: wheel.traction,
      forceN: wheel.force,
      slipMetersPerSecond,
    };
  }
  function observe(dt: number) {
    if (offsets.length === 1) return { left: sampleWheel(0, dt), right: sampleWheel(1, dt) };
    // Observe once per shaft per physical substep. A side encoder reports
    // mean travel. Parallel motors add torque and power, not angular speed.
    const axles = offsets.map((offsetMeters, i) => ({
      offsetMeters,
      left: sampleWheel(2 * i, dt),
      right: sampleWheel(2 * i + 1, dt),
    }));
    function combine(side: 'left' | 'right'): WheelSample {
      const samples = axles.map((pair) => pair[side]);
      const sum = (get: (wheel: WheelSample) => number) => samples.reduce((n, w) => n + get(w), 0);
      return {
        turns: sum((w) => w.turns) / samples.length,
        rpm: sum((w) => w.rpm) / samples.length,
        torqueNm: sum((w) => w.torqueNm),
        powerW: sum((w) => w.powerW),
        workJ: sum((w) => w.workJ),
        brakingJ: sum((w) => w.brakingJ ?? 0),
        slipLossJ: sum((w) => w.slipLossJ ?? 0),
        rollingLossJ: sum((w) => w.rollingLossJ ?? 0),
        ...(samples[0]?.gearLossJ !== undefined ? { gearLossJ: sum((w) => w.gearLossJ ?? 0) } : {}),
        heatRatio: Math.max(...samples.map((w) => w.heatRatio ?? 0)),
        loadN: sum((w) => w.loadN ?? 0),
        compressionMeters: Math.max(...samples.map((w) => w.compressionMeters ?? 0)),
        lateralForceN: sum((w) => w.lateralForceN ?? 0),
        lateralSliding: samples.some((w) => w.lateralSliding),
        tractionN: sum((w) => w.tractionN ?? 0),
        forceN: sum((w) => w.forceN ?? 0),
        slipMetersPerSecond: sum((w) => w.slipMetersPerSecond ?? 0) / samples.length,
        utilization: Math.max(...samples.map((w) => w.utilization)),
        contact: samples.some((w) => w.contact),
        slipping: samples.some((w) => w.slipping),
        stalled: samples.some((w) => w.stalled),
        derated: samples.some((w) => w.derated),
      };
    }
    return { left: combine('left'), right: combine('right'), axles };
  }
  // Use the solver's soft normal contact on every tyre. The hard
  // shoulders remain available for kerbs and large compression.
  const treads = new Set<Shape>(wheels.map((w) => w.tread));
  const feet = wheels.map((wheel) => wheel.hub.vsub(v(0, 0, radius)));
  if (caster) feet.push(local(assembly?.caster?.x ?? -casterX, assembly?.caster?.y ?? 0, 0));
  return {
    chassis,
    axle,
    frame,
    feet,
    actuate,
    observe,
    updateFork,
    forkProbe,
    carriageShapes: new Set(carriage.map((c) => chassis.shapes[c.index]!)),
    halfZ,
    treads,
    radial,
    isRolling,
    stop,
  };
}
