import type { DrivePoint } from './studio-calibration.js';
import { addRoundBorder, isRoundTable, roundGap } from './field-perimeter.js';
import { graspSurface, bodyRotation, bodyExtents } from './world-tilt.js';
import {
  openGap,
  liftTravel,
  jawContact,
  carriageKg,
  clampForce,
  rackForce,
} from './studio-warehouse-lift.js';
import { forkPatches, forkPose } from './studio-fork.js';
import {
  Body,
  Box,
  ContactEquation,
  ContactMaterial,
  ConvexPolyhedron,
  Cylinder,
  Equation,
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
  fieldSurface,
  objectInertiaFactor,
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
  foamBox = false;
  round?: { radius: number; can: boolean; rolling: number; spin: number };
  private quietSince: number | undefined;
  private restingCap?: Vec3;
  private quietLimit() {
    // An upright can touches a plane along the rim. Different rim vertices
    // enter the contact manifold and can briefly exceed 1 mm/s even at rest.
    // Qualify those pulses by actual travel over the whole quiet interval.
    // A can rolling on its side retains the same threshold as a ball.
    if (!this.round) return 0.012;
    if (!this.round.can || Math.abs(this.vectorToWorldFrame(Z).z) < 0.9999) return 0.001;
    if (this.quietSince === undefined) (this.restingCap ??= new Vec3()).copy(this.position);
    if (this.restingCap && this.restingCap.distanceSquared(this.position) > 0.00002 ** 2) return 0;
    return 0.003;
  }
  drivenContact() {
    this.quietSince = undefined;
    if (this.sleepState === Body.SLEEPING) this.wakeUp();
  }
  override sleepTick(time: number) {
    if (
      !this.allowSleep ||
      this.sleepState === Body.SLEEPING ||
      this.velocity.length() > this.quietLimit() ||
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
class ContactTangent extends FrictionEquation {
  impulse = 0;
  constructor(
    readonly contact: LoadedContact,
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
class LoadedContact extends ContactEquation {
  impulse = 0;
  readonly along: ContactTangent;
  readonly across: ContactTangent;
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
    this.a = source.a;
    this.b = source.b;
    this.eps = source.eps;
    this.along = new ContactTangent(this, dt);
    this.across = new ContactTangent(this, dt);
    const a = source.bi.getVelocityAtWorldPoint(source.bi.position.vadd(source.ri), new Vec3());
    const b = source.bj.getVelocityAtWorldPoint(source.bj.position.vadd(source.rj), new Vec3());
    const t = this.along.t;
    a.vsub(b, t);
    tangents(this.ni, t, this.across.t);
  }
  override addToWlambda(delta: number) {
    super.addToWlambda(delta);
    this.impulse += delta;
  }
}
function tangents(n: Vec3, along: Vec3, across: Vec3) {
  along.addScaledVector(-along.dot(n), n, along);
  if (along.normalize() < 1e-8) {
    n.tangents(along, across);
    along.normalize();
  }
  n.cross(along, across);
}

// Rolling and spin resistance are moments. The lever is in metres and the
// normal impulse is updated as the solver distributes the load over the patch.
class ContactMoment extends Equation {
  impulse = 0;
  other?: ContactMoment;
  constructor(
    readonly contact: LoadedContact,
    axis: Vec3,
    readonly lever: number,
    dt: number,
  ) {
    super(contact.bi, contact.bj, 0, 0);
    axis.negate(this.jacobianElementA.rotational);
    this.jacobianElementB.rotational.copy(axis);
    this.setSpookParams(1e8, 3, dt);
  }
  override computeB(dt: number) {
    return -this.computeGW() * this.b - dt * this.computeGiMf();
  }
  override computeGiMGt() {
    // Cannon assumes unit linear Jacobians. This row is a pure couple.
    return super.computeGiMGt() - this.bi.invMassSolve - this.bj.invMassSolve;
  }
  override computeGWlambda() {
    const limit = this.lever * this.contact.impulse;
    this.maxForce = this.other
      ? Math.sqrt(Math.max(0, limit ** 2 - this.other.impulse ** 2))
      : limit;
    this.minForce = -this.maxForce;
    return super.computeGWlambda();
  }
  override addToWlambda(delta: number) {
    super.addToWlambda(delta);
    this.impulse += delta;
  }
}

// On the side of a can the actual point of support follows the circular
// cross-section continuously. A polygon vertex would act as a wheel chock.
function sideContact(c: ContactEquation, body: StudioBody) {
  if (!body.round?.can) return;
  const axis = body.vectorToWorldFrame(Z);
  const tilt = c.ni.dot(axis);
  if (Math.abs(tilt) > 0.02) return;
  const offset = body === c.bi ? c.ri : c.rj;
  const axial = offset.dot(axis);
  const radial = c.ni.addScaledVector(-tilt, axis);
  radial.normalize();
  radial.scale(body === c.bi ? body.round.radius : -body.round.radius, offset);
  offset.addScaledVector(axial, axis, offset);
  return axis;
}
function resistRotation(
  solver: GSSolver,
  c: LoadedContact,
  body: StudioBody,
  axis: Vec3 | undefined,
  factor: number,
  dt: number,
) {
  const round = body.round;
  if (!round || (round.can && !axis)) return;
  const roll = round.radius * round.rolling * factor;
  if (roll > 0 && axis) solver.addEquation(new ContactMoment(c, axis, roll, dt));
  else if (roll > 0) {
    const a = c.bi.angularVelocity.vsub(c.bj.angularVelocity),
      b = new Vec3();
    tangents(c.ni, a, b);
    const along = new ContactMoment(c, a, roll, dt);
    const across = new ContactMoment(c, b, roll, dt);
    along.other = across;
    across.other = along;
    solver.addEquation(along);
    solver.addEquation(across);
  }
  const spin = round.radius * Math.min(c.mu, round.spin * factor);
  if (spin > 0) solver.addEquation(new ContactMoment(c, c.ni, spin, dt));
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
  ev3S2 = true,
) {
  let contactAudio: RoboticsWorldState['contactAudio'];
  let impactJ = 0,
    slideW = 0;
  const approach: number[] = [];
  class ImpulseSolver extends GSSolver {
    override solve(dt: number, world: World) {
      // Replace the default m*g rows with a single circular friction budget
      // per patch, proportional to its actual normal impulse.
      if (world.frictionEquations.length)
        this.equations = this.equations.filter((row) => !(row instanceof FrictionEquation));
      const sliding: LoadedContact[] = [];
      const up = chassis.vectorToWorldFrame(Z);
      const indices = new Map(this.equations.map((row, i) => [row, i]));
      for (const c of world.contacts) {
        if (!c.enabled) continue;
        if (driveModel.treads.has(c.si) || driveModel.treads.has(c.sj))
          c.setSpookParams(driveModel.radial, 3, dt);
        const load = deck.has(c.bi) ? c.bj : deck.has(c.bj) ? c.bi : undefined;
        const cargo = load ?? (isSupport(c.bi) ? c.bj : isSupport(c.bj) ? c.bi : undefined);
        // The rigid default (100 MN/m) makes gram-scale foam blocks
        // chatter on a stationary deck. Use the same estimated 1.5 kN/m
        // compliance as the grip model. Bound sag for edited masses at
        // 0.1 mm per supporting point under the block's own weight.
        if (load instanceof StudioBody && load.foamBox)
          c.setSpookParams(Math.max(1500, (load.mass * g) / 0.0001), 3, dt);
        const axis = cargo instanceof StudioBody ? sideContact(c, cargo) : undefined;
        const { bi, bj } = c;
        const pair =
          bi.material && bj.material && world.getContactMaterial(bi.material, bj.material);
        let mu = (pair ?? world.defaultContactMaterial).friction;
        // The drive law also handles rolling on a box or a moving platform.
        // Adding dry sliding friction here would brake the wheel twice.
        if ((bi === chassis || bj === chassis) && driveModel.isRolling(c, up)) continue;
        if (load === chassis) {
          mu = 0.35 * surface.gripMultiplier;
          // Estimated frame stiffness: 5 N indents a cover by 25 µm.
          c.setSpookParams(200000, 4, dt);
        }
        if (mu <= 0) continue;
        const index = indices.get(c);
        if (index === undefined) continue;
        const contact = new LoadedContact(c, mu, dt);
        this.equations[index] = contact;
        this.addEquation(contact.along);
        this.addEquation(contact.across);
        if (cargo instanceof StudioBody && cargo.round)
          resistRotation(this, contact, cargo, axis, load ? surface.resistanceMultiplier : 1, dt);
        sliding.push(contact);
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
      slideW = Math.max(slideW, slidingW);
      held?.joint.project(dt);
      manipulator?.project(dt);
      return iterations;
    }
  }
  const solver = new ImpulseSolver();
  const precise = source.physics.accuracy === 'precise';
  // Stacks transfer the normal load across multiple moving surfaces.
  // Allow the extra tangential rows to converge before testing for rest.
  solver.iterations = precise ? 36 : source.field.bodies.length > 1 ? 24 : 18;
  solver.tolerance = 1e-8;
  const engine = new World({ gravity: vector(0, 0, -g), allowSleep: true, solver });
  const ground = new Material();
  const floor = new Body({ material: ground, shape: new Plane(), collisionFilterMask: 1 });
  engine.addBody(floor);
  const surface = fieldSurface(source.field.surface, source.field.surfaceTuning);
  const { field, robot, initialPose: p } = source;
  const { widthMeters: w, heightMeters: h } = field;
  const deck = new Set([floor]);
  const walls = new Material();
  const isSupport = (b: Body) => b.material === walls || (b instanceof StudioBody && !b.round);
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
  // Match all three coefficients: two objects can differ in their friction
  // on the road even when they have identical object-to-object contacts.
  const surfaces = new Map<string, Material>();
  function material(mu: number, bounce: number, resistance: number) {
    const key = [mu, bounce, resistance].join('/');
    const existing = surfaces.get(key);
    if (existing) return existing;
    const mat = new Material();
    surfaces.set(key, mat);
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
    pair(mat, Math.sqrt(mu * mu), bounce);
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
        (item.slidingFrictionCoefficient ?? contact) * surface.gripMultiplier,
      ),
      sleepSpeedLimit: 0.012,
      sleepTimeLimit: 0.28,
      linearDamping: 0.001,
      angularDamping: 0.012,
    });
    body.foamBox = box && item.appearance?.material === 'foam';
    body.addShape(shape, vector(), !box && !ball ? pitch : undefined);
    // Use the object's own axes. Inertia derived from a world-aligned
    // bounding box would change merely by turning a box on the field.
    if (body.mass > 0) {
      const m = body.mass;
      if ('radiusMeters' in item) {
        const radius = item.radiusMeters;
        body.round = {
          radius,
          can: !ball,
          rolling: item.rollingResistanceCoefficient ?? (ball ? 0.02 : 0.002),
          spin: ball ? (item.spinResistanceCoefficient ?? 0.01) : 0,
        };
        const axial = m * radius ** 2 * objectInertiaFactor(item);
        const transverse = ball ? axial : axial / 2 + (m * height ** 2) / 12;
        body.inertia.set(transverse, transverse, axial);
      } else {
        const w = item.widthMeters,
          d = item.depthMeters;
        body.inertia.set(d * d + height * height, w * w + height * height, w * w + d * d);
        body.inertia.scale(m / 12, body.inertia);
      }
      const { x, y, z } = body.inertia;
      body.invInertia.set(1 / x, 1 / y, 1 / z);
      body.updateInertiaWorld(true);
    }
    engine.addBody(body);
    objects.set(item.id, body);
  }
  const bodies = [...field.bodies].sort(byId),
    balls = [...field.balls].sort(byId);
  for (const item of [...bodies, ...balls].sort(byId)) add(item);
  const driveModel = buildDrive(
    source,
    model,
    engine,
    material(0.35, 0, 0),
    assembly,
    point,
    ev3S2,
  );
  const { chassis, halfZ, axle, actuate, observe, updateFork } = driveModel;
  if (arm) engine.removeBody(chassis);
  let drive: DriveSample | undefined;
  let degrees = EV3_PARK,
    target = EV3_PARK,
    liftRate = 0;
  const rack = assembly?.liftKit === 'gripper';
  const equipped = model === 'ev3' || rack;
  let gap = openGap;
  let rackStall: number | undefined;
  let forkStall: number | undefined;
  let checkFork = false;
  let held:
    { body: Body; id: string; joint: ReturnType<typeof forkGrip>; force?: number } | undefined;
  function release() {
    if (held) {
      held.joint.release();
    }
    held = undefined;
    gap = openGap;
  }
  function stopDrive() {
    if (arm) return;
    driveModel.stop();
    target = degrees;
    liftRate = 0;
    rackStall = undefined;
    forkStall = undefined;
    checkFork = false;
    if (rack && !held && gap !== openGap) {
      gap = openGap;
      updateFork(degrees, chassis, gap);
    }
    if (model) {
      drive = { ...observe(0) };
      if (equipped)
        drive.lift = {
          degrees,
          target,
          blocked: false,
          ...(rack ? { gapMeters: gap } : {}),
          torqueNm: 0,
          loadKg: held ? supportedLoad(held.body).mass : 0,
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
    if (equipped) updateFork(EV3_PARK, probe);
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
    if (equipped) {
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
  // Only a real upward contact can unload a descending gripper. Table edges
  // and lateral impacts must not detach a carried box.
  function resisted(body: Body, sign: number, carriage = false) {
    const up = chassis.vectorToWorldFrame(Z);
    return engine.contacts.some((c) => {
      const first = c.bi === body;
      if (!c.enabled || (!first && c.bj !== body)) return false;
      const other = first ? c.bj : c.bi;
      if (other === chassis || other === held?.body) return false;
      if (carriage && !driveModel.carriageShapes.has(first ? c.si : c.sj)) return false;
      return sign * (first ? 1 : -1) * up.dot(c.ni) > 0.6;
    });
  }

  // Follow the compressive contacts above the pads. Count a crate once
  // even when a box manifold has four corners. A ceiling is a hard stop,
  // not a zero-mass payload. Recompute as upper crates can slide off.
  function supportedLoad(body: Body) {
    const stack = new Set([body]);
    const up = chassis.vectorToWorldFrame(Z);
    let mass = body.mass,
      ceiling = false;
    for (const lower of stack) {
      for (const c of engine.contacts) {
        if (!c.enabled) continue;
        const first = c.bi === lower;
        if (!first && c.bj !== lower) continue;
        const other = first ? c.bj : c.bi;
        if (other === chassis || stack.has(other) || (first ? 1 : -1) * up.dot(c.ni) <= 0.6)
          continue;
        if (!other.mass) ceiling = true;
        else {
          stack.add(other);
          mass += other.mass;
        }
      }
    }
    return { mass, ceiling };
  }

  function moveRack(dt: number): NonNullable<DriveSample['lift']> {
    let blocked = false;
    const sign = Math.sign(target - degrees);
    let load = 0;
    const sample = () => ({
      degrees,
      target,
      gapMeters: gap,
      blocked,
      loadKg: load,
      torqueNm: Math.min(rackForce, (carriageKg + load) * g) * 0.01,
      ...(held ? { carried: held.id } : {}),
    });
    const stall = () => {
      liftRate = 0;
      blocked = true;
      rackStall = load;
      return sample();
    };
    if (held) {
      const landed = sign < 0 && resisted(held.body, -1);
      if (landed || held.joint.separated()) {
        release();
        load = 0;
        liftRate = 0;
        updateFork(degrees, chassis, gap);
        // A landing ends this downstroke. Driving the carriage farther
        // would push the jaws through the supporting object.
        if (landed) {
          rackStall = undefined;
          target = degrees;
          return sample();
        }
        // Slipping ends the stroke. Never close on another object during it.
        return stall();
      }
      const top = supportedLoad(held.body);
      load = top.mass;
      if (sign > 0 && (top.ceiling || (load + carriageKg) * g >= rackForce)) return stall();
    }
    if (rackStall !== undefined) {
      if (!held) load = rackStall;
      return stall();
    }
    if (!held && sign <= 0 && gap !== openGap) {
      gap = openGap;
      updateFork(degrees, chassis, gap);
    }
    if (!sign) {
      liftRate = 0;
      return sample();
    }
    if (resisted(chassis, sign, true)) return stall();
    if (sign > 0 && !held && !liftRate) {
      const picks = [];
      for (const spec of bodies) {
        const body = objects.get(spec.id)!;
        const loc = chassis.pointToLocalFrame(body.position).vsub(axle);
        if (Math.abs(loc.x - 0.126) > 0.08 || Math.abs(loc.y) > 0.005) continue;
        const q = chassis.quaternion.conjugate().mult(body.quaternion);
        const contact = jawContact(
          spec.kind,
          loc.x,
          loc.y,
          loc.z + halfZ,
          degrees,
          graspSurface(spec, [q.x, q.y, q.z, q.w]),
        );
        if (contact) picks.push({ spec, body, ...contact });
      }
      if (picks.length > 1) {
        blocked = true;
        return sample();
      }
      const pick = picks[0];
      if (pick) {
        const { spec, body, points } = pick;
        const force = clampForce(spec.contactFrictionCoefficient ?? 0.3);
        // Close before transmitting any force. Recheck the object each step
        // so a load that has left the jaws cannot be picked up remotely.
        gap = Math.max(pick.gap, gap - 0.24 * dt);
        updateFork(degrees, chassis, gap);
        if (gap > pick.gap) return sample();
        const top = supportedLoad(body);
        load = top.mass;
        if (!body.mass || top.ceiling || load * g >= force || (load + carriageKg) * g >= rackForce)
          return stall();
        held = {
          id: spec.id,
          body,
          force,
          joint: forkGrip(engine, chassis, body, points, axle, halfZ),
        };
      } else if (gap !== openGap) {
        gap = openGap;
        updateFork(degrees, chassis, gap);
      }
    }
    // Linear rack with a finite force/speed curve and acceleration limit.
    // Motion is transmitted via the two jaw patches, never by setting cargo poses.
    const available = Math.max(0, 1 - ((load + carriageKg) * g) / rackForce);
    const acceleration = Math.min(5, (rackForce * available) / (load + carriageKg));
    const maxSpeed = sign > 0 ? 0.27 * available : 0.27;
    const distance = liftTravel(target - degrees);
    const desired = sign * Math.min(maxSpeed, Math.sqrt(2 * acceleration * Math.abs(distance)));
    const step = acceleration * dt;
    liftRate += Math.max(-step, Math.min(step, desired - liftRate));
    const delta = liftRate * dt;
    const next =
      sign * delta >= Math.abs(distance)
        ? target
        : Math.max(0, Math.min(EV3_PARK, degrees + delta * 1000));
    held?.joint.translate(vector(0, 0, liftTravel(next - degrees)));
    degrees = next;
    if (degrees === target) liftRate = 0;
    if (held && degrees === 0 && sign < 0) {
      release();
      load = 0;
    }
    updateFork(degrees, chassis, gap);
    return sample();
  }
  const forkProbe = driveModel.forkProbe;
  const forkSolids = forkProbe ? engine.bodies.filter((b) => !b.mass) : [];
  const forkNarrow = forkProbe ? new Narrowphase(engine) : undefined;
  function forkBlocked(next: number) {
    if (!forkProbe || !forkNarrow || next === degrees) return false;
    const probe = forkProbe,
      narrow = forkNarrow;
    probe.position.copy(chassis.position);
    probe.quaternion.copy(chassis.quaternion);
    const nearby = forkSolids.filter(
      (b) => b.position.distanceTo(chassis.position) <= b.boundingRadius + 0.2,
    );
    const probes = nearby.map(() => probe);
    function penetrations(angle: number) {
      updateFork(angle, probe);
      const hits: World['contacts'] = [];
      narrow.getContacts(probes, nearby, engine, hits, [], [], []);
      const depth = new Map<Body, number>();
      for (const c of hits) {
        const d = c.bi.position.vadd(c.ri).vsub(c.bj.position.vadd(c.rj)).dot(c.ni);
        const obstacle = c.bi === probe ? c.bj : c.bi;
        if (d > 0.00001) depth.set(obstacle, Math.max(depth.get(obstacle) ?? 0, d));
      }
      return depth;
    }
    const after = penetrations(next);
    if (!after.size) return false;
    // The chassis may already be pressing against a support. Allow retreat.
    const before = penetrations(degrees);
    for (const [b, d] of after) if (d > (before.get(b) ?? 0) + 1e-6) return true;
    return false;
  }
  function lift(dt: number): NonNullable<DriveSample['lift']> {
    const upward = target > degrees;
    const support = held && supportedLoad(held.body);
    // End the downstroke on the first upward reaction from a shelf or
    // another load. Keep the pad height until the next explicit command.
    if (held && target < degrees && forkHeight(degrees) > 0.004 && resisted(held.body, -1)) {
      release();
      liftRate = 0;
      target = degrees;
      return { ...stepFork(degrees, degrees, 0, dt), target, loadKg: 0 };
    }
    if (forkStall !== undefined || (upward && support?.ceiling)) {
      liftRate = 0;
      const loadKg = support?.mass ?? forkStall ?? 0;
      forkStall = loadKg;
      return { ...stepFork(degrees, degrees, loadKg, dt), degrees, blocked: true, loadKg, target };
    }
    if (!held && upward && checkFork) {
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
          degrees,
        );
        if (!patches) continue;
        const top = supportedLoad(body);
        const initial = stepFork(degrees, target, top.mass, dt);
        if (initial.blocked || top.ceiling) {
          // Latch the overload. A momentary loss of a contact manifold must
          // not restart the lift or let it pass through the upper crate.
          checkFork = false;
          forkStall = top.mass;
          return { ...initial, degrees, blocked: true, target, loadKg: top.mass };
        }
        const joint = forkGrip(engine, chassis, body, patches, axle, halfZ);
        held = { id: spec.id, body, joint };
        break;
      }
    }
    checkFork = false;
    const mass = support?.mass ?? (held ? supportedLoad(held.body).mass : 0);
    const value = stepFork(degrees, target, mass, dt);
    if (held) {
      // Acceleration-limited fork: a speed step would place the constraint
      // several mm away from the load before its first contact impulse.
      const speed = (value.degrees - degrees) / dt;
      const limit = Math.min(12, Math.max(1, (4 / mass - g) * 0.7));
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
    }
    if (forkBlocked(value.degrees)) {
      liftRate = 0;
      forkStall = mass;
      return {
        ...value,
        degrees,
        target,
        blocked: true,
        loadKg: mass,
        ...(held ? { carried: held.id } : {}),
      };
    }
    if (held) {
      const previous = forkPose(degrees);
      const pad = forkPose(value.degrees);
      held.joint.translate(vector(pad.front - previous.front, 0, pad.rise - previous.rise));
      if (!value.degrees || held.joint.separated()) {
        if (value.degrees > 0) {
          forkStall = 0;
          value.blocked = true;
        }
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
      loadKg: held ? mass : 0,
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
      if (!equipped || !Number.isFinite(angle) || angle < 0 || angle > EV3_PARK)
        throw Error('Для мотора A задайте угол от 0 до 105°.');
      if (angle !== target) {
        const stalled = forkStall !== undefined;
        rackStall = undefined;
        forkStall = undefined;
        checkFork = !rack && angle > degrees && (target === degrees || stalled);
      }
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
        const fork = rack ? moveRack(dt) : equipped ? lift(dt) : undefined;
        if (!arm) actuate(left, right, dt);
        held?.joint.limit(held.force ?? 4, dt);
        manipulator?.limit(hand?.force ?? 0, dt);
        // A slow encoder approach is often below Cannon's wake speed.
        // Keep only cargo touching a driven chassis awake. Otherwise it
        // becomes an immovable obstacle in the last millimetres of a push.
        if (!arm && (left || right || (rack && liftRate)))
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
