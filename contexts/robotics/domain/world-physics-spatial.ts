import type { DrivePoint } from './studio-calibration.js';
import { addRoundBorder, isRoundTable, roundGap } from './field-perimeter.js';
import { graspSurface, bodyRotation, bodyExtents } from './world-tilt.js';
import { forkPatches } from './studio-fork.js';
import {
  Body,
  Box,
  ContactEquation,
  ContactMaterial,
  ConvexPolyhedron,
  Cylinder,
  FrictionEquation,
  GSSolver,
  Material,
  Narrowphase,
  Plane,
  Quaternion,
  Sphere,
  Vec3,
  World,
  type Shape,
} from 'cannon-es';
import {
  EV3_PARK,
  forkHeight,
  stepFork,
  type DriveSample,
  type StudioChassis,
} from './studio-actuators.js';
import {
  ROBOTICS_FIELD_SURFACES,
  type RoboticsWorldV3Document,
  type RoboticsBody,
} from './world-document.js';
import { spatialBottom, ROBOTICS_PHYSICS_LIMITS, type SpatialTransform } from './world-physics.js';
import { armMechanism, forkGrip, type ArmTarget, type ArmPart } from './studio-contact.js';
import { buildDrive, FORK_GROUP } from './studio-chassis.js';
import { roadFrame, roadSurface, spatialObstacles } from './world-terrain.js';
import type { RoboticsWorldState } from './world.js';
import type { RoboticsMechanicalSnapshot } from './world-physics-planck.js';

// Cannon's default sleep metric adds rad/s to m/s. At the centimetre
// scale this keeps solver noise alive until even a centred tower slides.
// Require a quiet period in metres at the centre AND at the outer edge.
class StudioBody extends Body {
  private quietSince: number | undefined;
  drivenContact() {
    this.quietSince = undefined;
    if (this.sleepState === Body.SLEEPING) this.wakeUp();
  }
  override sleepTick(time: number) {
    if (
      !this.allowSleep ||
      this.sleepState === Body.SLEEPING ||
      this.velocity.length() > 0.012 ||
      this.angularVelocity.length() * this.boundingRadius > 0.035
    ) {
      this.quietSince = undefined;
      return;
    }
    this.quietSince ??= time;
    if (time - this.quietSince >= this.sleepTimeLimit) {
      this.quietSince = undefined;
      this.sleep();
    }
  }
}

const g = 9.81;
// In Cannon GS the multiplier is published only after the last iteration.
// Track the live impulses instead, so a corner can only resist sliding
// while it actually bears weight, even during an impact or a rollover.
class DeckTangent extends FrictionEquation {
  impulse = 0;
  constructor(
    readonly contact: DeckContact,
    dt: number,
  ) {
    super(contact.bi, contact.bj, 0);
    this.ri = contact.ri;
    this.rj = contact.rj;
    this.setSpookParams(1e8, 3, dt);
  }
  override computeGWlambda() {
    const c = this.contact;
    const other = this === c.along ? c.across : c.along;
    const limit = Math.sqrt(Math.max(0, (c.mu * c.impulse) ** 2 - other.impulse ** 2));
    this.maxForce = limit;
    this.minForce = -limit;
    return super.computeGWlambda();
  }
  override addToWlambda(delta: number) {
    super.addToWlambda(delta);
    this.impulse += delta;
  }
}
class DeckContact extends ContactEquation {
  impulse = 0;
  readonly along: DeckTangent;
  readonly across: DeckTangent;
  constructor(
    readonly source: ContactEquation,
    readonly mu: number,
    dt: number,
  ) {
    super(source.bi, source.bj);
    this.ri = source.ri;
    this.rj = source.rj;
    this.ni = source.ni;
    this.restitution = source.restitution;
    // Estimated local frame stiffness: 5 N indents a cover by 25 µm.
    // A perfectly rigid shell chatters between adjacent support points.
    this.setSpookParams(200000, 4, dt);
    this.along = new DeckTangent(this, dt);
    this.across = new DeckTangent(this, dt);
    const a = source.bi.getVelocityAtWorldPoint(source.bi.position.vadd(source.ri), new Vec3());
    const b = source.bj.getVelocityAtWorldPoint(source.bj.position.vadd(source.rj), new Vec3());
    const t = this.along.t;
    a.vsub(b, t);
    t.addScaledVector(-t.dot(this.ni), this.ni, t);
    if (t.normalize() > 1e-8) this.ni.cross(t, this.across.t);
    else this.ni.tangents(t, this.across.t);
  }
  override addToWlambda(delta: number) {
    super.addToWlambda(delta);
    this.impulse += delta;
  }
}
const Z = new Vec3(0, 0, 1);
const pitch = new Quaternion().setFromAxisAngle(new Vec3(1, 0, 0), Math.PI / 2);
const vector = (x = 0, y = 0, z = 0) => new Vec3(x, y, z);
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const yaw = (a: number) => new Quaternion().setFromAxisAngle(Z, a);
const block = (w: number, d: number, h: number) => new Box(vector(w / 2, d / 2, h / 2));
function heading(body: Body) {
  const axis = body.quaternion.vmult(vector(1));
  return Math.atan2(axis.y, axis.x);
}
function transform(body: Body): SpatialTransform {
  const { position: p, quaternion: q, angularVelocity: a, velocity: v } = body;
  if (
    ![p.x, p.y, p.z, q.x, q.y, q.z, q.w, a.x, a.y, a.z, v.x, v.y, v.z].every(Number.isFinite) ||
    v.length() > 50 ||
    a.length() > 2000 ||
    p.z < -0.02
  )
    throw Error('Предмет вышел за пределы пространственной модели. Сбросьте запуск.');
  return {
    centerZMeters: p.z,
    rotation: [q.x, q.y, q.z, q.w],
    velocityZMetersPerSecond: v.z,
    spin: [a.x, a.y, a.z],
  };
}
type Snapshot = RoboticsMechanicalSnapshot &
  Pick<RoboticsWorldState, 'chassis' | 'movingIn3D' | 'contactAudio'>;

// Coordinate frame shared with Studio: metres, seconds, kg, Z up. Only the
// clock in world-runtime advances time. Each session owns its solver.
export function createSpatialPhysics(
  source: RoboticsWorldV3Document,
  model?: StudioChassis,
  arm = false,
  assembly?: import('./studio-dynamics.js').DriveAssembly,
  point?: DrivePoint,
) {
  let contactAudio: RoboticsWorldState['contactAudio'];
  let impactJ = 0,
    slideW = 0;
  const approach: number[] = [];
  class ImpulseSolver extends GSSolver {
    override solve(dt: number, world: World) {
      // Cannon's GS solver clamps impulses before converting them to N.
      // Contact friction starts as mu*m*g in N for each tangent. Split the
      // impulse budget over contact points on each pair of surfaces.
      const count = new Map<number, number>();
      const pair = (eq: World['frictionEquations'][number]) =>
        Math.min(eq.bi.index, eq.bj.index) * world.bodies.length +
        Math.max(eq.bi.index, eq.bj.index);
      for (const eq of world.frictionEquations)
        count.set(pair(eq), (count.get(pair(eq)) ?? 0) + 0.5);
      for (const eq of world.frictionEquations) {
        const scale = dt / count.get(pair(eq))!;
        eq.maxForce *= scale;
        eq.minForce *= scale;
      }
      // The generic chassis/road material has no sliding drag because
      // working tyres and the caster already have a separate drive law.
      const sliding: DeckContact[] = [];
      if (!arm) {
        const up = chassis.vectorToWorldFrame(Z);
        for (const c of world.contacts) {
          if (!c.enabled) continue;
          if (driveModel.treads.has(c.si) || driveModel.treads.has(c.sj))
            c.setSpookParams(driveModel.radial, 3, dt);
          if (
            !((c.bi === chassis && deck.has(c.bj)) || (c.bj === chassis && deck.has(c.bi))) ||
            driveModel.isRolling(c, up)
          )
            continue;
          const index = this.equations.indexOf(c);
          if (index < 0) continue;
          const contact = new DeckContact(c, 0.35 * surface.gripMultiplier, dt);
          this.equations[index] = contact;
          this.addEquation(contact.along);
          this.addEquation(contact.across);
          sliding.push(contact);
        }
      }
      // Measure approach before the solver removes the normal velocity.
      // Resting weight and sustained pressure at a stop are not impacts.
      for (let i = 0; i < world.contacts.length; i++) {
        const c = world.contacts[i]!;
        approach[i] = c.enabled ? c.getImpactVelocityAlongNormal() : 0;
      }
      const iterations = super.solve(dt, world);
      for (const c of sliding) c.source.multiplier = c.multiplier;
      for (let i = 0; i < world.contacts.length; i++) {
        const speed = approach[i]!,
          force = world.contacts[i]!.multiplier;
        if (speed > 0.06 && force > 0) impactJ += 0.5 * speed * force * dt;
      }
      // Only residual relative motion at the contact dissipates energy.
      // A rolling ball's centre moves, while its contact patch stays still.
      let slidingW = 0;
      for (const c of sliding)
        for (const eq of [c.along, c.across]) {
          const slip = eq.computeGW();
          if (Math.abs(slip) > 0.025) slidingW += Math.max(0, -slip * eq.multiplier);
        }
      for (const eq of world.frictionEquations) {
        if (!eq.enabled || !eq.multiplier) continue;
        const slip = eq.computeGW();
        if (Math.abs(slip) > 0.025) slidingW += Math.max(0, -slip * eq.multiplier);
      }
      slideW = Math.max(slideW, slidingW);
      held?.joint.project(dt);
      manipulator?.project(dt);
      return iterations;
    }
  }
  const solver = new ImpulseSolver();
  const precise = source.physics.accuracy === 'precise';
  solver.iterations = precise ? 36 : 18;
  solver.tolerance = 1e-8;
  const engine = new World({ gravity: vector(0, 0, -g), allowSleep: true, solver });
  const ground = new Material();
  const floor = new Body({ material: ground, shape: new Plane(), collisionFilterMask: 1 });
  engine.addBody(floor);
  const surface = ROBOTICS_FIELD_SURFACES.find((s) => s.id === source.field.surface)!;
  const { field, robot, initialPose: p } = source;
  const { widthMeters: w, heightMeters: h } = field;
  const deck = new Set([floor]);
  const walls = new Material();
  function fixed(
    x: number,
    y: number,
    z: number,
    width: number,
    depth: number,
    height: number,
    angle = 0,
    part?: ReturnType<typeof spatialObstacles> extends Iterable<infer T> ? T : never,
  ) {
    if (height <= 0) return;
    const road = part?.road;
    const orientation = part ? new Quaternion(...part.rotation) : yaw(angle);
    const shape = part?.slope
      ? new ConvexPolyhedron({
          vertices: part.local.map((p) => vector(p.x, p.y, p.z)),
          faces: part.faces.map((f) => f.indices.slice()),
        })
      : block(width, depth, height);
    const b = new Body({
      shape,
      collisionFilterMask: 1,
      position: vector(x, y, z),
      quaternion: orientation,
      material: road ? ground : walls,
    });
    engine.addBody(b);
    if (road) deck.add(b);
  }
  if (field.border !== false) {
    if (isRoundTable(field))
      addRoundBorder(field, 0.08, (x, y, width, depth, angle) =>
        fixed(x, y, 2, width, depth, 4, angle),
      );
    else {
      for (const x of [-0.04, w + 0.04]) fixed(x, h / 2, 2, 0.08, h + 0.16, 4);
      for (const y of [-0.04, h + 0.04]) fixed(w / 2, y, 2, w, 0.08, 4);
    }
  }
  for (const o of spatialObstacles(field.obstacles)) {
    fixed(o.x, o.y, o.z, o.width, o.depth, o.height, 0, o);
  }
  const materials: { mat: Material; mu: number; bounce: number }[] = [
    { mat: walls, mu: 0.45, bounce: 0.2 },
  ];
  function material(mu: number, bounce: number, resistance: number) {
    const mat = new Material();
    const pair = (other: Material, friction: number, restitution: number) => {
      engine.addContactMaterial(
        new ContactMaterial(mat, other, {
          friction,
          restitution,
          contactEquationStiffness: 1e8,
          contactEquationRelaxation: 3,
          frictionEquationStiffness: 1e8,
          frictionEquationRelaxation: 3,
        }),
      );
    };
    pair(ground, resistance, bounce);
    for (const other of materials)
      pair(other.mat, Math.sqrt(mu * other.mu), Math.max(bounce, other.bounce));
    materials.push({ mat, mu, bounce });
    return mat;
  }
  const objects = new Map<string, Body>();
  function add(item: RoboticsBody | RoboticsWorldV3Document['field']['balls'][number]) {
    const box = 'kind' in item && item.kind === 'box';
    const ball = !('kind' in item);
    const height = ball ? item.radiusMeters * 2 : item.heightMeters;
    const shape: Shape = !('radiusMeters' in item)
      ? block(item.widthMeters, item.depthMeters, height)
      : ball
        ? new Sphere(item.radiusMeters)
        : new Cylinder(item.radiusMeters, item.radiusMeters, height, 24);
    const contact = item.contactFrictionCoefficient ?? 0.3;
    const bottom = spatialBottom(source, item);
    const body = new StudioBody({
      mass: box && item.fixed ? 0 : item.massKg,
      position: vector(
        item.xMeters,
        item.yMeters,
        bottom + (ball ? height / 2 : bodyExtents(item).z),
      ),
      quaternion: new Quaternion(...bodyRotation(item)),
      material: material(
        contact,
        item.restitution,
        ball ? contact : item.slidingFrictionCoefficient * surface.resistanceMultiplier,
      ),
      sleepSpeedLimit: 0.012,
      sleepTimeLimit: 0.28,
      linearDamping: 0.001,
      angularDamping: 0.012,
    });
    body.addShape(shape, vector(), !box && !ball ? pitch : undefined);
    // Body.updateMassProperties approximates every shape by its bounding box.
    // Use the sphere's own I = 2mr²/5 for rolling and tangential impulses.
    if (shape instanceof Sphere && body.mass > 0) {
      shape.calculateLocalInertia(body.mass, body.inertia);
      const inverse = 1 / body.inertia.x;
      body.invInertia.set(inverse, inverse, inverse);
      body.updateInertiaWorld(true);
    }
    engine.addBody(body);
    objects.set(item.id, body);
  }
  const bodies = [...field.bodies].sort(byId),
    balls = [...field.balls].sort(byId);
  for (const item of [...bodies, ...balls].sort(byId)) add(item);
  const driveModel = buildDrive(source, model, engine, material(0.35, 0, 0), assembly, point);
  const { chassis, halfZ, axle, actuate, observe, updateFork } = driveModel;
  if (arm) engine.removeBody(chassis);
  function supportNormal(body: Body) {
    const sum = vector();
    for (const c of engine.contacts) {
      if (!c.enabled || c.multiplier <= 0) continue;
      const sign = c.bi === body && deck.has(c.bj) ? -1 : c.bj === body && deck.has(c.bi) ? 1 : 0;
      if (sign * c.ni.z > 1e-6) sum.addScaledVector(sign * c.multiplier, c.ni, sum);
    }
    return sum.normalize() > 0 ? sum : undefined;
  }
  let drive: DriveSample | undefined;
  let degrees = EV3_PARK,
    target = EV3_PARK,
    liftRate = 0;
  let held: { body: Body; id: string; joint: ReturnType<typeof forkGrip> } | undefined;
  function release() {
    if (held) {
      held.joint.release();
    }
    held = undefined;
  }
  function stopDrive() {
    if (arm) return;
    driveModel.stop();
    target = degrees;
    liftRate = 0;
    if (model) {
      drive = { ...observe(0) };
      if (model === 'ev3')
        drive.lift = {
          degrees,
          target,
          blocked: false,
          torqueNm: 0,
          loadKg: held?.body.mass ?? 0,
          ...(held ? { carried: held.id } : {}),
        };
    }
  }
  function rightRobot() {
    if (arm) throw Error('На колёса можно поставить только мобильного робота.');
    const origin = driveModel.frame();
    const pose = { xMeters: origin.x, yMeters: origin.y, headingRadians: heading(chassis) };
    const surface = roadFrame(field.obstacles, pose, halfZ);
    const quaternion = new Quaternion(...surface.rotation);
    const position = vector(origin.x, origin.y, surface.centerZMeters).vsub(quaternion.vmult(axle));
    for (const foot of driveModel.feet) {
      const p = position.vadd(quaternion.vmult(foot));
      const outside = isRoundTable(field)
        ? roundGap(field, p.x, p.y) < 0
        : p.x < 0 || p.y < 0 || p.x > w || p.y > h;
      if (outside || Math.abs(roadSurface(field.obstacles, p.x, p.y).height - p.z) > 1e-6)
        throw Error('Нельзя поставить робота на колёса. Под всеми колёсами нужна опора.');
    }
    // Test the complete assembly against live objects without touching
    // simulation time, body transforms, contacts or the fork constraint.
    // Carrying masks out fork collisions, so probe the released geometry.
    const probe = new Body({ mass: chassis.mass, position, quaternion });
    probe.shapes = chassis.shapes.map((shape) =>
      shape.collisionFilterGroup === FORK_GROUP && shape instanceof Box
        ? new Box(shape.halfExtents)
        : shape,
    );
    probe.shapeOffsets = chassis.shapeOffsets.map((v) => v.clone());
    probe.shapeOrientations = chassis.shapeOrientations.map((q) => q.clone());
    if (model === 'ev3') updateFork(EV3_PARK, probe);
    const others = engine.bodies.filter((b) => b !== chassis);
    const hits: World['contacts'] = [];
    new Narrowphase(engine).getContacts(
      others.map(() => probe),
      others,
      engine,
      hits,
      [],
      [],
      [],
    );
    for (const c of hits) {
      const penetration = c.bi.position.vadd(c.ri).vsub(c.bj.position.vadd(c.rj)).dot(c.ni);
      if (penetration > 1e-6)
        throw Error('Нельзя поставить робота на колёса. Мешает препятствие или предмет.');
    }
    release();
    if (model === 'ev3') {
      degrees = EV3_PARK;
      updateFork(degrees);
    }
    chassis.position.copy(position);
    chassis.quaternion.copy(quaternion);
    chassis.previousPosition.copy(position);
    chassis.interpolatedPosition.copy(position);
    chassis.previousQuaternion.copy(quaternion);
    chassis.interpolatedQuaternion.copy(quaternion);
    chassis.updateInertiaWorld(true);
    chassis.aabbNeedsUpdate = true;
    engine.broadphase.dirty = true;
    // A previous tyre contact cannot propel a newly righted robot.
    engine.contacts = engine.contacts.filter((c) => c.bi !== chassis && c.bj !== chassis);
    stopDrive();
  }
  function lift(dt: number): NonNullable<DriveSample['lift']> {
    if (!held && degrees === 0 && target > 0) {
      for (const spec of bodies) {
        const body = objects.get(spec.id)!;
        if (!body.mass) continue;
        const local = chassis.pointToLocalFrame(body.position);
        // Check footprint and clearance in the moving chassis frame, including roll.
        const relative = chassis.quaternion.conjugate().mult(body.quaternion);
        const q = [relative.x, relative.y, relative.z, relative.w] as const;
        const patches = forkPatches(
          spec.kind,
          local.x - axle.x,
          local.y - axle.y,
          local.z - axle.z + halfZ - bodyExtents(spec, q).z,
          graspSurface(spec, q),
        );
        if (!patches) continue;
        const initial = stepFork(0, target, body.mass, dt);
        if (initial.blocked) return { ...initial, target, loadKg: body.mass };
        const joint = forkGrip(engine, chassis, body, patches, axle, halfZ);
        held = { id: spec.id, body, joint };
        break;
      }
    }
    const value = stepFork(degrees, target, held?.body.mass ?? 0, dt);
    if (held) {
      // Acceleration-limited fork: a speed step would place the constraint
      // several mm away from the load before its first contact impulse.
      const speed = (value.degrees - degrees) / dt;
      const limit = Math.min(12, Math.max(1, (4 / held.body.mass - g) * 0.7));
      const change = ((limit * 180) / Math.PI / 0.072) * dt;
      const rate = Math.min(
        Math.abs(speed),
        Math.sqrt(((2 * change) / dt) * Math.abs(target - degrees)),
      );
      liftRate += Math.max(-change, Math.min(change, Math.sign(speed) * rate - liftRate));
      const next = Math.max(0, Math.min(EV3_PARK, degrees + liftRate * dt));
      value.degrees =
        speed === 0 || Math.sign(target - degrees) !== Math.sign(target - next)
          ? value.degrees
          : next;
      const reach = (angle: number) =>
        0.064 * Math.cos((angle * Math.PI) / 180) + 0.032 * Math.sin((angle * Math.PI) / 180);
      held.joint.translate(
        vector(
          reach(value.degrees) - reach(degrees),
          0,
          forkHeight(value.degrees) - forkHeight(degrees),
        ),
      );
      if (!value.degrees || held.joint.separated()) {
        release();
        liftRate = 0;
      }
    }
    if (value.degrees === target) liftRate = 0;
    if (degrees !== value.degrees) updateFork(value.degrees);
    degrees = value.degrees;
    return {
      ...value,
      target,
      loadKg: held?.body.mass ?? 0,
      ...(held ? { carried: held.id } : {}),
    };
  }
  function record(body: Body) {
    return {
      xMeters: body.position.x,
      yMeters: body.position.y,
      headingRadians: heading(body),
      velocityXMetersPerSecond: body.velocity.x,
      velocityYMetersPerSecond: body.velocity.y,
      angularVelocityRadiansPerSecond: body.angularVelocity.z,
      spatial: transform(body),
    };
  }
  function snapshot(): Snapshot {
    const c = record(chassis);
    const origin = driveModel.frame();
    const velocity = chassis.getVelocityAtWorldPoint(origin, vector());
    const movingIn3D = [...objects.values()].some(
      (b) => b.mass > 0 && b.allowSleep && b.sleepState !== Body.SLEEPING,
    );
    return {
      // Reset is the original scene. Going through atan2 at time zero
      // changes a quarter turn by one ULP and can swap +pi and -pi.
      pose:
        engine.stepnumber === 0
          ? { ...p }
          : { xMeters: origin.x, yMeters: origin.y, headingRadians: c.headingRadians },
      robotVelocity: {
        velocityXMetersPerSecond: velocity.x,
        velocityYMetersPerSecond: velocity.y,
        angularVelocityRadiansPerSecond: c.angularVelocityRadiansPerSecond,
      },
      ...(!arm ? { chassis: { ...c.spatial, centerZMeters: origin.z } } : {}),
      movingIn3D,
      ...(contactAudio ? { contactAudio } : {}),
      bodies: bodies.map((spec) => {
        const body = objects.get(spec.id)!;
        const sample = record(body);
        const elevation = body.position.z - bodyExtents(spec, sample.spatial.rotation).z;
        return {
          id: spec.id,
          ...sample,
          ...(engine.stepnumber === 0 ? { headingRadians: spec.headingRadians } : {}),
          elevationMeters: elevation < 1e-6 ? 0 : elevation,
        };
      }),
      balls: balls.map((spec) => ({ id: spec.id, ...record(objects.get(spec.id)!) })),
      ...(drive ? { drive } : {}),
    };
  }
  const manipulator = arm ? armMechanism(engine, objects) : undefined;
  return {
    read: snapshot,
    stopDrive,
    rightRobot,
    armReactions: () => manipulator?.reactions() ?? [],
    releaseIfSeparated: () => manipulator?.releaseIfSeparated() ?? false,
    setLift(angle: number) {
      if (model !== 'ev3' || !Number.isFinite(angle) || angle < 0 || angle > EV3_PARK)
        throw Error('Для мотора A задайте угол от 0 до 105°.');
      target = angle;
    },
    sweepUpperServo(from: number, to: number, seconds: number) {
      if (
        ![from, to, seconds].every(Number.isFinite) ||
        seconds <= 0 ||
        Math.min(from, to) < 0 ||
        Math.max(from, to) > 180 ||
        Math.abs(to - from) > 600 * seconds + 1e-8
      )
        return;
      if (assembly && !assembly.pusher) return;
      const actuator = assembly?.pusher;
      const sign = actuator?.sign ?? 1;
      const rad = (actuator?.yaw ?? 0) + (sign * ((from - 90) * Math.PI)) / 180,
        omega = (sign * ((to - from) * Math.PI)) / (180 * seconds);
      for (const spec of balls) {
        const body = objects.get(spec.id)!;
        const point = chassis.pointToLocalFrame(body.position);
        const dx = point.x - axle.x - (actuator?.x ?? 0.05924429438),
          dy = point.y - axle.y - (actuator?.y ?? 0);
        const reach = Math.min(
          actuator?.length ?? 0.07,
          Math.max(0, dx * Math.cos(rad) + dy * Math.sin(rad)),
        );
        const normal = vector(
          dx - reach * Math.cos(rad),
          dy - reach * Math.sin(rad),
          point.z - axle.z + halfZ - (actuator?.z ?? 0.092),
        );
        if (normal.length() > spec.radiusMeters + 0.004 || normal.normalize() === 0) continue;
        const n = chassis.vectorToWorldFrame(normal);
        const speed =
          omega * reach * (Math.cos(rad) * normal.y - Math.sin(rad) * normal.x) -
          body.velocity.vsub(chassis.getVelocityAtWorldPoint(body.position, vector())).dot(n);
        if (speed > 0) {
          body.wakeUp();
          // Both bodies receive the same impulse at the contact. Account
          // for the chassis' angular response and bound the servo torque.
          const offset = body.position.vsub(chassis.position);
          const arm = offset.cross(n);
          const inverse =
            body.invMass + chassis.invMass + arm.dot(chassis.invInertiaWorld.vmult(arm));
          const lever = Math.abs(reach * (Math.cos(rad) * normal.y - Math.sin(rad) * normal.x));
          const impulse = n.scale(
            Math.min(
              (speed * (1 + spec.restitution)) / inverse,
              (0.18 * seconds) / Math.max(0.001, lever),
            ),
          );
          if (speed > 0.06) impactJ += 0.5 * speed * impulse.length();
          body.applyImpulse(impulse);
          chassis.applyImpulse(impulse.negate(), offset);
        }
      }
    },
    step(left: number, right: number, hand?: ArmTarget, parts: readonly ArmPart[] = []) {
      if (
        !Number.isFinite(left + right) ||
        Math.max(Math.abs(left), Math.abs(right)) > 5 ||
        Math.abs(right - left) / robot.wheelTrackMeters >
          ROBOTICS_PHYSICS_LIMITS.angularRadiansPerSecond
      )
        throw Error('Скорость колёс превышает предел физического профиля.');

      const tick = ROBOTICS_PHYSICS_LIMITS.stepMicroseconds / 1e6;
      // Bound the travel of falling loads on the thinnest (10 mm) decks.
      const speed = Math.max(
        manipulator?.follow(hand, parts, tick) ?? 0,
        ...Array.from(objects.values(), (b) => b.velocity.length()),
        chassis.velocity.length(),
      );
      const n = Math.max(precise ? 4 : 2, Math.min(32, Math.ceil((speed * tick) / 0.004)));
      const dt = tick / n;
      for (let i = 0; i < n; i++) {
        const fork = model === 'ev3' ? lift(dt) : undefined;
        if (!arm) actuate(left, right, dt);
        held?.joint.limit(4, dt);
        manipulator?.limit(hand?.force ?? 0, dt);
        // A slow encoder approach is often below Cannon's wake speed.
        // Keep only cargo touching a driven chassis awake. Otherwise it
        // becomes an immovable obstacle in the last millimetres of a push.
        if (!arm && (left || right))
          for (const c of engine.contacts) {
            if (!c.enabled) continue;
            const load = c.bi === chassis ? c.bj : c.bj === chassis ? c.bi : undefined;
            if (load instanceof StudioBody && load.mass > 0) load.drivenContact();
          }
        engine.step(dt);
        manipulator?.sample(1 / n);
        if (model)
          drive = {
            ...observe(dt),
            ...(fork ? { lift: fork } : {}),
          };
        for (const spec of balls) {
          const body = objects.get(spec.id)!;
          if (body.sleepState === Body.SLEEPING || !spec.rollingResistanceCoefficient) continue;
          const normal = supportNormal(body);
          if (!normal) continue;
          // Rolling loss acts along the support, without damping rebound or spin about its normal.
          const lateral = (u: Vec3) => u.addScaledVector(-u.dot(normal), normal);
          const tangent = lateral(body.velocity),
            speed = tangent.length();
          if (speed < 1e-10) continue;
          const loss =
            spec.rollingResistanceCoefficient * surface.resistanceMultiplier * g * normal.z * dt;
          const change = -Math.min(1, loss / speed);
          body.velocity.addScaledVector(change, tangent, body.velocity);
          body.angularVelocity.addScaledVector(
            change,
            lateral(body.angularVelocity),
            body.angularVelocity,
          );
        }
      }
      // Use physical time and a short peak hold, independent of RAF and
      // solver subdivisions. Replace records so earlier snapshots stay immutable.
      const atMicroseconds = Math.round(engine.time * 1e6);
      if (
        impactJ > 0.00002 &&
        (!contactAudio?.impact ||
          atMicroseconds - contactAudio.impact.atMicroseconds >= 45000 ||
          impactJ > contactAudio.impact.energyJ)
      )
        contactAudio = { ...contactAudio, impact: { atMicroseconds, energyJ: impactJ } };
      if (slideW > 0.001)
        contactAudio = { ...contactAudio, slide: { atMicroseconds, powerW: slideW } };
      impactJ = slideW = 0;
      return snapshot();
    },
  };
}
