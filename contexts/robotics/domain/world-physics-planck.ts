import type { DrivePoint } from './studio-calibration.js';
import { addRoundBorder, isRoundTable } from './field-perimeter.js';
import { forkBarRadius, forkFront, forkPad, forkPatches, forkPivot } from './studio-fork.js';
import {
  createStudioAxle,
  EV3_PARK,
  stepFork,
  forkHeight,
  type DriveSample,
  type StudioChassis,
} from './studio-actuators.js';
import { obstacleFootprints } from './world-terrain.js';
/** Versioned mechanical adapter. Imported only by the lazy Robotics runtime subpath. */
import { terrainHeight } from './world-terrain.js';
import { World, Vec2, Box, Circle, MotorJoint, type Body } from 'planck';
import {
  ROBOTICS_ACCURACY_PRESETS,
  fieldSurface,
  usesAssemblyMass,
  type RoboticsWorldV3Document,
} from './world-document.js';
import {
  robotRectangle,
  ROBOTICS_PHYSICS_LIMITS,
  type RoboticsBallState,
} from './world-physics.js';
import type { RoboticsPose } from './world-document.js';
import type { RoboticsRigidBodyState } from './world.js';

/** Fixed per profile, never a global Planck Settings mutation. kg and seconds are unchanged. */
export const ROBOTICS_ENGINE_LENGTH_SCALE = 10;
const SCALE = ROBOTICS_ENGINE_LENGTH_SCALE;
const GRAVITY = 9.81;
const angle = (value: number): number => Math.atan2(Math.sin(value), Math.cos(value));
const byId = <T extends { id: string }>(a: T, b: T): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

export interface RoboticsMechanicalSnapshot {
  readonly drive?: DriveSample;
  readonly pose: RoboticsPose;
  readonly balls: readonly RoboticsBallState[];
  readonly bodies: readonly RoboticsRigidBodyState[];
  readonly robotVelocity: {
    readonly velocityXMetersPerSecond: number;
    readonly velocityYMetersPerSecond: number;
    readonly angularVelocityRadiansPerSecond: number;
  };
}
export function createPlanckRoboticsPhysics(
  source: RoboticsWorldV3Document,
  model?: StudioChassis,
  assembly?: import('./studio-dynamics.js').DriveAssembly,
  point?: DrivePoint,
): {
  stopDrive(): void;
  setLift: (degrees: number) => void;
  read(): RoboticsMechanicalSnapshot;
  sweepUpperServo(fromDegrees: number, toDegrees: number, seconds: number): void;
  step(leftMetersPerSecond: number, rightMetersPerSecond: number): RoboticsMechanicalSnapshot;
} {
  const engine = new World({ gravity: Vec2(0, 0), allowSleep: false });
  engine.setContinuousPhysics(true);
  // A joint's connected-body exclusion must never exclude boundary/wall fixtures.
  const frictionAnchor = engine.createBody();
  const brakes = new Map<Body, { joint: MotorJoint; force: number; torque: number }>();
  const surface = fieldSurface(source.field.surface, source.field.surfaceTuning);
  const friction = point?.grip ?? source.physics.tireFrictionCoefficient * surface.gripMultiplier;
  const accuracy = ROBOTICS_ACCURACY_PRESETS.find((item) => item.id === source.physics.accuracy)!;
  let parkedEnvelope: import('planck').Fixture | undefined;
  const balls = new Map<string, Body>();
  const bodies = new Map<string, Body>();
  const createBody = (
    position: RoboticsPose,
    mass: number,
    radius: number | null,
    width: number,
    depth: number,
    contactFriction: number,
    restitution: number,
    resistance: number,
    spherical = false,
    fixed = false,
    fork = false,
  ): Body => {
    const body = engine.createBody({
      type: fixed ? 'static' : 'dynamic',
      position: Vec2(position.xMeters * SCALE, position.yMeters * SCALE),
      angle: position.headingRadians,
      bullet: true,
      allowSleep: false,
    });
    if (fork) {
      // Preserve the rear edge, axle, mass and inertia. Leave the space
      // between the two lips clear so a cylinder can reach both inner edges.
      const rear = -width / 2;
      const front = forkPivot.x + 0.016;
      const hull = new Box(
        ((front - rear) * SCALE) / 2,
        (depth * SCALE) / 2,
        Vec2(((front + rear) * SCALE) / 2, 0),
      );
      const material = { friction: contactFriction, restitution };
      body.createFixture(hull, material);
      // Retain the full planar collision envelope while the fork is parked.
      parkedEnvelope = body.createFixture(
        new Box(
          ((width / 2 - front) * SCALE) / 2,
          (depth * SCALE) / 2,
          Vec2(((width / 2 + front) * SCALE) / 2, 0),
        ),
        material,
      );
      // Each contacting polygon has a collision skin. Inset the end pads
      // by the two skins, keeping the shared contact plane at forkFront.
      const reach = forkFront * SCALE - 2 * hull.getRadius();
      const bar = (forkPivot.x + forkPad.x + forkBarRadius) * SCALE - 2 * hull.getRadius();
      body.createFixture(
        new Box(
          forkBarRadius * SCALE,
          (forkPad.y - forkPad.width / 2) * SCALE,
          Vec2(bar - forkBarRadius * SCALE, 0),
        ),
        material,
      );
      for (const sign of [-1, 1]) {
        body.createFixture(
          new Box(
            (reach - front * SCALE) / 2,
            (forkPad.width * SCALE) / 2,
            Vec2((reach + front * SCALE) / 2, sign * forkPad.y * SCALE),
          ),
          material,
        );
      }
      body.setMassData({
        mass,
        center: Vec2(0, 0),
        I: (mass * (width ** 2 + depth ** 2) * SCALE ** 2) / 12,
      });
      return body;
    }
    const area = radius === null ? width * depth : Math.PI * radius * radius;
    body.createFixture(
      radius === null
        ? new Box((width * SCALE) / 2, (depth * SCALE) / 2)
        : new Circle(radius * SCALE),
      { density: mass / (area * SCALE ** 2), friction: contactFriction, restitution },
    );
    if (fixed) return body;
    if (radius !== null)
      body.setMassData({
        mass,
        center: Vec2(0, 0),
        I: (spherical ? 0.4 : 1) * mass * radius ** 2 * SCALE ** 2,
      });
    if (resistance > 0) {
      const force =
        resistance *
        (spherical ? surface.resistanceMultiplier : surface.gripMultiplier) *
        mass *
        GRAVITY;
      const contactRadius = radius === null ? Math.hypot(width, depth) / 3 : (radius * 2) / 3;
      // Zero bias means no position spring. Planck 1.4.2 FrictionJoint aliases oldImpulse;
      // its supported MotorJoint equivalent copies it and resolves static resistance correctly.
      const brake = new MotorJoint(
        {
          correctionFactor: 0,
          maxForce: force * SCALE,
          maxTorque: force * contactRadius * SCALE ** 2,
        },
        frictionAnchor,
        body,
      );
      engine.createJoint(brake);
      if (model === 'ev3')
        brakes.set(body, {
          joint: brake,
          force: force * SCALE,
          torque: force * contactRadius * SCALE ** 2,
        });
    }
    return body;
  };
  const definitions = [
    ...source.field.balls.map((ball) => ({ id: ball.id, category: 'ball' as const, ball })),
    ...source.field.bodies.map((body) => ({ id: body.id, category: 'body' as const, body })),
  ].sort(byId);
  for (const definition of definitions) {
    if (definition.category === 'ball') {
      const ball = definition.ball;
      balls.set(
        ball.id,
        createBody(
          { ...ball, headingRadians: ball.headingRadians ?? 0 },
          ball.massKg,
          ball.radiusMeters,
          0,
          0,
          ball.contactFrictionCoefficient!,
          ball.restitution,
          ball.rollingResistanceCoefficient!,
          true,
        ),
      );
    } else {
      const body = definition.body;
      bodies.set(
        body.id,
        createBody(
          body,
          body.massKg,
          body.kind === 'can' ? body.radiusMeters : null,
          body.kind === 'box' ? body.widthMeters : 0,
          body.kind === 'box' ? body.depthMeters : 0,
          body.contactFrictionCoefficient,
          body.restitution,
          body.slidingFrictionCoefficient,
          false,
          body.kind === 'box' && body.fixed,
        ),
      );
    }
  }
  const measured =
    assembly && usesAssemblyMass(source.physics) && source.physicsProfile === 'rigid-body-2d-v1'
      ? assembly.mass
      : source.physics.robotMassKg;
  const envelope = robotRectangle(source, source.initialPose);
  const chassis = createBody(
    source.initialPose,
    measured,
    null,
    envelope.halfX * 2,
    envelope.halfY * 2,
    0.35,
    0,
    0,
    false,
    false,
    model === 'ev3' && source.physicsProfile === 'rigid-body-2d-v1',
  );
  const wall = (x: number, y: number, width: number, depth: number, heading = 0): void => {
    const body = engine.createBody({ position: Vec2(x * SCALE, y * SCALE), angle: heading });
    body.createFixture(new Box((width * SCALE) / 2, (depth * SCALE) / 2), {
      friction: 0.35,
      restitution: 0,
    });
  };
  const { widthMeters: width, heightMeters: height } = source.field;
  const thickness = 0.05;
  if (source.field.border !== false) {
    if (isRoundTable(source.field)) addRoundBorder(source.field, thickness, wall);
    else {
      wall(-thickness / 2, height / 2, thickness, height + thickness * 2);
      wall(width + thickness / 2, height / 2, thickness, height + thickness * 2);
      wall(width / 2, -thickness / 2, width + thickness * 2, thickness);
      wall(width / 2, height + thickness / 2, width + thickness * 2, thickness);
    }
  }
  for (const item of obstacleFootprints(source.field.obstacles).sort(byId))
    wall(
      item.xMeters + item.widthMeters / 2,
      item.yMeters + item.heightMeters / 2,
      item.widthMeters,
      item.heightMeters,
      item.headingRadians ?? 0,
    );

  const axles =
    model && source.physicsProfile === 'rigid-body-2d-v1'
      ? ([
          createStudioAxle(
            model,
            source,
            assembly?.wheelInertia[0],
            1,
            assembly?.motorSupplyVolt,
            measured / 2,
            point,
          ),
          createStudioAxle(
            model,
            source,
            assembly?.wheelInertia[1],
            -1,
            assembly?.motorSupplyVolt,
            measured / 2,
            point,
          ),
        ] as const)
      : undefined;
  let sample: DriveSample | undefined;
  let degrees = EV3_PARK,
    target = EV3_PARK;
  let carried: { id: string; mass: number; joint: MotorJoint } | undefined;
  const raise = (seconds: number) => {
    if (!axles || model !== 'ev3') return;
    if (degrees === 0 && target > 0 && !carried) {
      // Capture only a load resting against the lowered crossbar, inside
      // its 56 mm clear span. Project oriented boxes onto the fork axes.
      for (const spec of [...source.field.bodies].sort(byId)) {
        if (spec.kind === 'box' && spec.fixed) continue;
        const b = bodies.get(spec.id)!;
        const local = chassis.getLocalPoint(b.getPosition());
        const a = b.getAngle() - chassis.getAngle();
        const patches = forkPatches(spec.kind, local.x / SCALE, local.y / SCALE, 0, {
          flat: true,
          heading: a,
          width: spec.kind === 'box' ? spec.widthMeters : spec.radiusMeters * 2,
          depth: spec.kind === 'box' ? spec.depthMeters : spec.radiusMeters * 2,
          height: spec.heightMeters,
        });
        if (!patches) continue;
        const lift = stepFork(0, target, spec.massKg, seconds);
        if (lift.blocked) {
          return { degrees, target, loadKg: spec.massKg, torqueNm: lift.torqueNm, blocked: true };
        }
        // A bounded planar joint keeps payload inertia and wall contacts in
        // the solver. No ground friction while the load is suspended.
        const joint = new MotorJoint(
          {
            linearOffset: local,
            angularOffset: a,
            maxForce: 4 * SCALE,
            maxTorque: 0.1 * SCALE * SCALE,
            correctionFactor: 0.25,
          },
          chassis,
          b,
        );
        engine.createJoint(joint);
        carried = { id: spec.id, mass: spec.massKg, joint };
        const brake = brakes.get(b);
        brake?.joint.setMaxForce(0);
        brake?.joint.setMaxTorque(0);
        break;
      }
    }
    const lift = stepFork(degrees, target, carried?.mass ?? 0, seconds);
    degrees = lift.degrees;
    parkedEnvelope?.setSensor(degrees !== EV3_PARK || !!carried);
    if (carried) {
      const load = bodies.get(carried.id)!;
      const offset = chassis.getLocalPoint(load.getPosition());
      const rest = carried.joint.getLinearOffset();
      if (degrees === 0 || Math.hypot(offset.x - rest.x, offset.y - rest.y) > 0.012 * SCALE) {
        engine.destroyJoint(carried.joint);
        const brake = brakes.get(load);
        if (brake) {
          brake.joint.setMaxForce(brake.force);
          brake.joint.setMaxTorque(brake.torque);
        }
        carried = undefined;
      }
    }
    return {
      ...lift,
      target,
      loadKg: carried?.mass ?? 0,
      ...(carried ? { carried: carried.id } : {}),
    };
  };
  const loads = [0, 0];
  const forces = [0, 0];
  const measure = (side: number, seconds: number) => {
    const point = chassis.getWorldPoint(
      Vec2(0, (side * source.robot.wheelTrackMeters * SCALE) / 2),
    );
    const velocity = chassis.getLinearVelocityFromWorldPoint(point);
    const index = side === 1 ? 0 : 1;
    const speed = Vec2.dot(velocity, chassis.getWorldVector(Vec2(1, 0))) / SCALE;
    const sample = axles![index].observe(speed, seconds);
    const loadN = loads[index]!;
    return {
      ...sample,
      contact: true,
      loadN,
      forceN: forces[index]!,
      tractionN: loadN * friction,
      slipMetersPerSecond: ((sample.rpm * Math.PI) / 30) * source.robot.wheelRadiusMeters - speed,
    };
  };
  const readBody = (id: string, body: Body): RoboticsRigidBodyState => {
    const position = body.getPosition(),
      velocity = body.getLinearVelocity();
    return {
      id,
      xMeters: position.x / SCALE,
      yMeters: position.y / SCALE,
      headingRadians: angle(body.getAngle()),
      velocityXMetersPerSecond: velocity.x / SCALE,
      velocityYMetersPerSecond: velocity.y / SCALE,
      angularVelocityRadiansPerSecond: body.getAngularVelocity(),
    };
  };
  const read = (): RoboticsMechanicalSnapshot => {
    const robot = readBody('robot', chassis);
    const states = [...bodies].map(([id, body]) => ({
      ...readBody(id, body),
      ...(id === carried?.id ? { elevationMeters: forkHeight(degrees) } : {}),
    }));
    const spheres = [...balls].map(([id, body]) => readBody(id, body));
    for (const state of [robot, ...states, ...spheres]) {
      if (
        ![
          state.xMeters,
          state.yMeters,
          state.headingRadians,
          state.velocityXMetersPerSecond,
          state.velocityYMetersPerSecond,
          state.angularVelocityRadiansPerSecond,
        ].every(Number.isFinite)
      )
        throw new Error('Физика не получила конечное состояние. Нажмите «Сбросить».');
      if (
        Math.hypot(state.velocityXMetersPerSecond, state.velocityYMetersPerSecond) >
          ROBOTICS_PHYSICS_LIMITS.ballSpeedMetersPerSecond ||
        Math.abs(state.angularVelocityRadiansPerSecond) >
          ROBOTICS_PHYSICS_LIMITS.angularRadiansPerSecond
      )
        throw new Error('Движение превышает предел физического профиля. Нажмите «Сбросить».');
    }
    return {
      pose: {
        xMeters: robot.xMeters,
        yMeters: robot.yMeters,
        headingRadians: robot.headingRadians,
      },
      robotVelocity: {
        velocityXMetersPerSecond: robot.velocityXMetersPerSecond,
        velocityYMetersPerSecond: robot.velocityYMetersPerSecond,
        angularVelocityRadiansPerSecond: robot.angularVelocityRadiansPerSecond,
      },
      balls: spheres.map(
        ({
          id,
          xMeters,
          yMeters,
          headingRadians,
          velocityXMetersPerSecond,
          velocityYMetersPerSecond,
        }) => ({
          id,
          xMeters,
          yMeters,
          headingRadians,
          velocityXMetersPerSecond,
          velocityYMetersPerSecond,
        }),
      ),
      bodies: states,
      ...(sample ? { drive: sample } : {}),
    };
  };
  const drive = (left: number, right: number, seconds: number): void => {
    const heading = chassis.getAngle();
    const forward = Vec2(Math.cos(heading), Math.sin(heading));
    const lateral = Vec2(-forward.y, forward.x);
    if (source.physicsProfile === 'kinematic-rover-bodies-v2') {
      const speed = (left + right) / 2;
      // A dynamic finite-mass body still collides with static walls. This actuator is intentionally ideal.
      chassis.setLinearVelocity(Vec2(speed * forward.x * SCALE, speed * forward.y * SCALE));
      chassis.setAngularVelocity((right - left) / source.robot.wheelTrackMeters);
      return;
    }
    const mass = chassis.getMass() + (carried?.mass ?? 0);
    const grip = (friction * mass * GRAVITY) / 2;
    for (const [side, target] of [
      [1, left],
      [-1, right],
    ]) {
      const point = chassis.getWorldPoint(
        Vec2(0, (side * source.robot.wheelTrackMeters * SCALE) / 2),
      );
      const velocity = chassis.getLinearVelocityFromWorldPoint(point);
      const longitudinal = Vec2.dot(velocity, forward) / SCALE;
      const transverse = Vec2.dot(velocity, lateral) / SCALE;
      const maximum = source.physics.maxWheelForceNewton;
      const axle = axles?.[side === 1 ? 0 : 1];
      const fx = axle
        ? axle.force(target, longitudinal, grip, seconds, (mass * GRAVITY) / 2)
        : Math.max(-maximum, Math.min(maximum, ((target - longitudinal) * mass) / (2 * 0.12)));
      const lateralForce = (-transverse * mass) / (2 * Math.max(seconds, 0.025));
      const fy = axle
        ? Math.sign(lateralForce) *
          Math.min(Math.abs(lateralForce), Math.sqrt(Math.max(0, grip * grip - fx * fx)))
        : lateralForce;
      const magnitude = Math.hypot(fx, fy);
      const traction = magnitude === 0 ? 1 : Math.min(1, grip / magnitude);
      const index = side === 1 ? 0 : 1;
      loads[index] = (mass * GRAVITY) / 2;
      forces[index] = fx * traction;
      chassis.applyForce(
        Vec2(
          (forward.x * fx + lateral.x * fy) * traction * SCALE,
          (forward.y * fx + lateral.y * fy) * traction * SCALE,
        ),
        point,
        true,
      );
    }
  };
  return {
    read,
    stopDrive() {
      chassis.setLinearVelocity(Vec2(0, 0));
      chassis.setAngularVelocity(0);
      target = degrees;
      if (axles) {
        for (const axle of axles) axle.stop();
        forces.fill(0);
        sample = {
          left: measure(1, 0),
          right: measure(-1, 0),
          ...(sample?.lift ? { lift: { ...sample.lift, target } } : {}),
        };
      }
    },
    setLift(value) {
      if (model !== 'ev3' || !Number.isFinite(value) || value < 0 || value > EV3_PARK)
        throw Error('Для мотора A задайте угол от 0 до 105°.');
      target = value;
    },
    // At the upper TT deck the lever only touches raised balls. The planar
    // solver then handles rolling resistance and subsequent contacts as usual.
    sweepUpperServo(fromDegrees, toDegrees, seconds) {
      if (
        ![fromDegrees, toDegrees, seconds].every(Number.isFinite) ||
        seconds <= 0 ||
        Math.min(fromDegrees, toDegrees) < 0 ||
        Math.max(fromDegrees, toDegrees) > 180 ||
        Math.abs(toDegrees - fromDegrees) > seconds * 600 + 1e-8
      )
        return;
      const yaw = chassis.getAngle(),
        center = chassis.getPosition();
      const direction = yaw + ((fromDegrees - 90) * Math.PI) / 180;
      const omega = ((toDegrees - fromDegrees) * Math.PI) / (180 * seconds);
      // v29 TT, SI units, relative to the axle centre.
      const shaft = 0.07335 - 0.01410570562,
        length = 0.07;
      const x = center.x / SCALE + shaft * Math.cos(yaw),
        y = center.y / SCALE + shaft * Math.sin(yaw);
      const ux = Math.cos(direction),
        uy = Math.sin(direction);
      for (const spec of source.field.balls) {
        const ball = balls.get(spec.id)!;
        const p = ball.getPosition(),
          vx = p.x / SCALE,
          vy = p.y / SCALE;
        const dz = Math.max(
          0,
          Math.abs(terrainHeight(source.field.obstacles, vx, vy) + spec.radiusMeters - 0.092) -
            0.0015,
        );
        if (dz >= spec.radiusMeters) continue;
        const reach = Math.min(length, Math.max(0, (vx - x) * ux + (vy - y) * uy));
        const dx = vx - x - reach * ux,
          dy = vy - y - reach * uy;
        const gap = Math.hypot(dx, dy);
        if (gap < 1e-9 || gap > 0.004 + Math.sqrt(spec.radiusMeters ** 2 - dz ** 2)) continue;
        const nx = dx / gap,
          ny = dy / gap,
          velocity = ball.getLinearVelocity();
        const closing =
          omega * reach * (ny * ux - nx * uy) - (velocity.x * nx + velocity.y * ny) / SCALE;
        if (closing <= 0) continue;
        const impulse = ball.getMass() * closing * (1 + spec.restitution) * SCALE;
        ball.applyLinearImpulse(Vec2(nx * impulse, ny * impulse), p, true);
      }
    },
    step: (left, right) => {
      if (
        ![left, right].every(Number.isFinite) ||
        Math.abs(left) > 5 ||
        Math.abs(right) > 5 ||
        Math.abs((right - left) / source.robot.wheelTrackMeters) >
          ROBOTICS_PHYSICS_LIMITS.angularRadiansPerSecond
      )
        throw new Error('Скорость колёс превышает предел физического профиля.');
      const seconds = ROBOTICS_PHYSICS_LIMITS.stepMicroseconds / 1_000_000 / accuracy.substeps;
      for (let substep = 0; substep < accuracy.substeps; substep++) {
        const lift = raise(seconds);
        drive(left, right, seconds);
        engine.step(seconds, accuracy.velocityIterations, accuracy.positionIterations);
        if (axles)
          sample = {
            left: measure(1, seconds),
            right: measure(-1, seconds),
            ...(lift ? { lift } : {}),
          };
      }
      return read();
    },
  };
}
