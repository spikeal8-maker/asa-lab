import { isRoundTable, roundRay } from './field-perimeter.js';
import { initialCourse, crossCourse, type CourseProgress } from './world-course.js';
import { tilted, bodyTransform, bodyExtents, rotationAngles } from './world-tilt.js';
import { spatialBottom } from './world-physics.js';
import { restartBottom, terrainHeight } from './world-terrain.js';
import { obstacleFootprints, extendRoboticsWorld } from './world-document.js';
/** Public robotics facade. Electrical motors, Arduino and committed time belong to Electronics. */
import {
  decodeRoboticsWorldDocument,
  isRoboticsWorldV3,
  type RoboticsPoint,
  type RoboticsPose,
  type RoboticsWorldDocument,
} from './world-document.js';
import {
  createRoboticsBallStates,
  findRoboticsCollision,
  ROBOTICS_PHYSICS_LIMITS,
  roboticsRayBall,
  roboticsRayWall,
  spatialEcho,
  stepRoboticsPhysics,
  validateRoboticsBallStates,
  validateRoboticsWorldGeometry,
  type RoboticsBallState,
} from './world-physics.js';
import { validateRoboticsWorldV3Geometry } from './world-geometry-v3.js';

import { sensorRay, staticEcho, ultrasound } from './studio-sensors.js';
export { spatialEcho } from './world-physics.js';
export { staticEcho, floorProbe } from './studio-sensors.js';
export * from './world-document.js';
export {
  findRoboticsCollision,
  ROBOTICS_PHYSICS_LIMITS,
  type RoboticsBallState,
} from './world-physics.js';

export interface RoboticsWorldState {
  readonly course?: CourseProgress;
  /** Measured mechanical state. The original RPM fields remain controller setpoints. */
  readonly chassis?: import('./world-physics.js').SpatialTransform;
  readonly movingIn3D?: boolean;
  /** Latest audible contact samples, timestamped on the fixed physics clock.
   * Keep the last impulse across ticks so a slow viewport cannot miss it. */
  readonly contactAudio?: {
    readonly impact?: { atMicroseconds: number; energyJ: number };
    readonly slide?: { atMicroseconds: number; powerW: number };
  };
  readonly drive?: import('./studio-actuators.js').DriveSample;
  readonly jointReactionsNm?: readonly number[];
  readonly joints?: readonly import('./studio-joints.js').JointSample[];
  readonly grasp?: {
    id?: string;
    massKg: number;
    forceN: number;
    requiredN: number;
    overload: boolean;
    opening?: number;
    /** Total closure of both pad linings and the contact region in the load. */
    compressionMeters?: number;
    /** Normal clamping force per jaw, before applying surface friction. */
    clampN?: number;
  };

  readonly pose: RoboticsPose;
  readonly balls: readonly RoboticsBallState[];
  /** Last accepted committed electronics observation, including a partial physical tick. */
  readonly atMicroseconds: number;
  /** Last fully committed physical tick. A failed tick preserves its complete starting state. */
  readonly physicsAtMicroseconds: number;
  readonly pendingLeftMeters: number;
  readonly pendingRightMeters: number;
  readonly leftRpm: number;
  readonly rightRpm: number;
  /** Each chassis sample remembers its own support, even when the route passes
   * above and below the same bridge. Pen samples carry the height of the touched surface. */
  readonly trail: readonly (RoboticsPose & {
    readonly penStart?: true;
    readonly surfaceZMeters?: number;
  })[];
  /** Pen samples share trail coordinates, never the chassis odometry. */
  readonly penTrace?: boolean;
  readonly haltReason: string | null;
  readonly bodies?: readonly RoboticsRigidBodyState[];
  readonly robotVelocity?: {
    readonly velocityXMetersPerSecond: number;
    readonly velocityYMetersPerSecond: number;
    readonly angularVelocityRadiansPerSecond: number;
  };
}
export interface RoboticsRigidBodyState extends RoboticsPose {
  readonly spatial?: import('./world-physics.js').SpatialTransform;
  readonly elevationMeters?: number;
  readonly id: string;
  readonly velocityXMetersPerSecond: number;
  readonly velocityYMetersPerSecond: number;
  readonly angularVelocityRadiansPerSecond: number;
}

export interface RoboticsDriveFrame {
  readonly atMicroseconds: number;
  /** Signed output-shaft RPM, already after the gearbox. */
  readonly leftRpm: number;
  readonly rightRpm: number;
}

type RayPoint = RoboticsPoint & { readonly zMeters?: number };
export type RoboticsDistanceMeasurement =
  | {
      readonly status: 'ok';
      readonly distanceMeters: number;
      readonly origin: RayPoint;
      readonly hit: RayPoint;
      readonly axis?: readonly [number, number, number];
    }
  | {
      readonly status: 'out-of-range' | 'no-echo' | 'invalid';
      readonly message: string;
      readonly origin: RayPoint | null;
      readonly hit: RayPoint | null;
      readonly distanceMeters?: number;
    };

export const ROBOTICS_SENSOR_INTERVAL_MICROSECONDS = 50_000;
// The gallery stores scene geometry without a robot or controller profile.
// Preserve a saved tower when the active project switches to planar motion.
export function worldForSavedField(
  world: RoboticsWorldDocument,
  field: RoboticsWorldDocument['field'],
) {
  const raised = (list: unknown) =>
    Array.isArray(list) && list.some((item) => item && (item.baseHeightMeters || tilted(item)));
  const tiltedTerrain =
    Array.isArray(field?.obstacles) && field.obstacles.some((item) => item && tilted(item));
  // A planar project cannot reach checkpoints on a bridge.
  const elevatedCourse =
    Array.isArray(field?.floorMarks) &&
    field.floorMarks.some((mark) => mark?.kind === 'area' && (mark.zone?.level ?? 0) > 0);
  return world.physicsProfile !== 'rigid-body-3d-v1' &&
    (raised(field?.bodies) || raised(field?.balls) || tiltedTerrain || elevatedCourse)
    ? extendRoboticsWorld(world, 'spatial')
    : world;
}

// A library entry contains a field and start coordinates, never a chassis.
// Opening an entry still goes through the regular world parser, including
// chassis clearance and sensor placement.
export function decodeSavedRoboticsField(
  world: RoboticsWorldDocument,
  snapshot: Pick<RoboticsWorldDocument, 'field' | 'initialPose'>,
): Pick<RoboticsWorldDocument, 'field' | 'initialPose'> {
  const decoded = decodeRoboticsWorldDocument({
    ...worldForSavedField(world, snapshot?.field),
    field: snapshot?.field,
    initialPose: snapshot?.initialPose,
  });
  const problem = isRoboticsWorldV3(decoded)
    ? validateRoboticsWorldV3Geometry(decoded, 'library')
    : validateRoboticsWorldGeometry(decoded, 'library');
  if (problem) throw Error(problem);
  return { field: decoded.field, initialPose: decoded.initialPose };
}

export function parseRoboticsWorldDocument(
  value: unknown,
):
  | { readonly ok: true; readonly world: RoboticsWorldDocument }
  | { readonly ok: false; readonly message: string } {
  try {
    const world = decodeRoboticsWorldDocument(value);
    const geometry = isRoboticsWorldV3(world)
      ? validateRoboticsWorldV3Geometry(world)
      : validateRoboticsWorldGeometry(world);
    if (geometry) throw new Error(geometry);
    const measurement = measureRoboticsDistance(world, world.initialPose);
    if (measurement.status !== 'ok' && measurement.status !== 'no-echo')
      throw new Error(measurement.message);
    return { ok: true, world };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Некорректный проект поля.',
    };
  }
}

/** A temporary start grid for another run. Never rewrite the saved reset positions.
 * Restoring roll/pitch as well as yaw preserves a tipped load and its support height. */
export function restartRoboticsCourse(world: RoboticsWorldDocument, state: RoboticsWorldState) {
  const spatial = world.physicsProfile === 'rigid-body-3d-v1';
  const balls = world.field.balls.map((original) => {
    const b = state.balls.find((o) => o.id === original.id);
    if (!b) return original;
    const shifted = { ...original, xMeters: b.xMeters, yMeters: b.yMeters };
    return {
      ...shifted,
      ...(spatial && b.spatial
        ? {
            ...rotationAngles(b.spatial.rotation),
            baseHeightMeters: restartBottom(
              world.field.obstacles,
              shifted,
              b.spatial.centerZMeters - original.radiusMeters,
            ),
          }
        : 'headingRadians' in b && typeof b.headingRadians === 'number'
          ? { headingRadians: b.headingRadians }
          : {}),
    };
  });
  const bodies = world.field.bodies?.map((original) => {
    const b = state.bodies?.find((o) => o.id === original.id);
    if (!b || (original.kind === 'box' && original.fixed)) return original;
    const shifted = {
      ...original,
      xMeters: b.xMeters,
      yMeters: b.yMeters,
      headingRadians: b.headingRadians,
    };
    if (!spatial || !b.spatial) return shifted;
    const load = { ...shifted, ...rotationAngles(b.spatial.rotation) };
    return {
      ...load,
      baseHeightMeters: restartBottom(
        world.field.obstacles,
        load,
        b.spatial.centerZMeters - bodyExtents(load).z,
      ),
    };
  });
  return parseRoboticsWorldDocument({
    ...world,
    field: { ...world.field, balls, ...(bodies ? { bodies } : {}) },
  });
}

/** Highest drawable support below the axle or pen, including fixed building blocks. */
export function drawingSurface(world: RoboticsWorldDocument, x: number, y: number, z: number) {
  let drop = staticEcho({ x, y, z, dx: 0, dy: 0, dz: -1 }, world.field.obstacles, true);
  if (isRoboticsWorldV3(world)) {
    const origin = { xMeters: x, yMeters: y };
    for (const body of world.field.bodies) {
      if (body.kind !== 'box' || !body.fixed) continue;
      const distance = spatialEcho(world, origin, 0, 0, z, body, body, undefined, -1);
      if (distance !== null) drop = Math.min(drop, distance);
    }
  }
  return Math.max(0, z - drop);
}

export function createRoboticsWorldState(world: RoboticsWorldDocument): RoboticsWorldState {
  const pose = { ...world.initialPose };
  return {
    ...initialCourse(world),
    pose,
    balls: createRoboticsBallStates(world),
    atMicroseconds: 0,
    physicsAtMicroseconds: 0,
    pendingLeftMeters: 0,
    pendingRightMeters: 0,
    leftRpm: 0,
    rightRpm: 0,
    trail: [
      world.physicsProfile === 'rigid-body-3d-v1'
        ? {
            ...pose,
            surfaceZMeters: terrainHeight(world.field.obstacles, pose.xMeters, pose.yMeters),
          }
        : pose,
    ],
    haltReason: null,
    ...(isRoboticsWorldV3(world)
      ? {
          bodies: world.field.bodies.map((body) => ({
            id: body.id,
            ...(tilted(body) ? { spatial: bodyTransform(body, spatialBottom(world, body)) } : {}),
            ...(body.baseHeightMeters ? { elevationMeters: body.baseHeightMeters } : {}),
            xMeters: body.xMeters,
            yMeters: body.yMeters,
            headingRadians: body.headingRadians,
            velocityXMetersPerSecond: 0,
            velocityYMetersPerSecond: 0,
            angularVelocityRadiansPerSecond: 0,
          })),
          robotVelocity: {
            velocityXMetersPerSecond: 0,
            velocityYMetersPerSecond: 0,
            angularVelocityRadiansPerSecond: 0,
          },
        }
      : {}),
  };
}

function validPose(pose: RoboticsPose): boolean {
  return !!pose && [pose.xMeters, pose.yMeters, pose.headingRadians].every(Number.isFinite);
}

function validateRuntime(world: RoboticsWorldDocument, state: RoboticsWorldState): string | null {
  const step = ROBOTICS_PHYSICS_LIMITS.stepMicroseconds;
  if (
    !Number.isSafeInteger(state.atMicroseconds) ||
    state.atMicroseconds < 0 ||
    !Number.isSafeInteger(state.physicsAtMicroseconds) ||
    state.physicsAtMicroseconds < 0 ||
    state.physicsAtMicroseconds % step !== 0 ||
    state.physicsAtMicroseconds > state.atMicroseconds ||
    state.atMicroseconds - state.physicsAtMicroseconds >= step ||
    ![state.leftRpm, state.rightRpm, state.pendingLeftMeters, state.pendingRightMeters].every(
      Number.isFinite,
    )
  )
    return 'Повреждено время или накопленное движение мира. Нажмите «Сбросить».';
  const pendingLimit =
    ((state.atMicroseconds - state.physicsAtMicroseconds) / 1_000_000) *
      ROBOTICS_PHYSICS_LIMITS.wheelSpeedMetersPerSecond +
    1e-10;
  if (
    Math.abs(state.pendingLeftMeters) > pendingLimit ||
    Math.abs(state.pendingRightMeters) > pendingLimit ||
    !validPose(state.pose) ||
    !Array.isArray(state.trail) ||
    state.trail.length < 1 ||
    state.trail.length > 800 ||
    !state.trail.every(validPose)
  )
    return 'Повреждено состояние мира. Нажмите «Сбросить».';
  if (findRoboticsCollision(world, state.pose))
    return 'Робот пересекает неподвижное тело. Нажмите «Сбросить».';
  return validateRoboticsBallStates(world, state.pose, state.balls);
}

/**
 * Integrate wheel travel between complete RPM observations onto a global 5 ms physical clock.
 * Display frames and sub-tick observation partitions never create extra physical ticks.
 * Electrical output is prescribed; no contact force is sent back as a fabricated motor load.
 */
export function advanceRoboticsWorld(
  world: RoboticsWorldDocument,
  state: RoboticsWorldState,
  frame: RoboticsDriveFrame,
  firstAfterStop = false,
): RoboticsWorldState {
  if (state.haltReason) return state;
  if (isRoboticsWorldV3(world))
    return {
      ...state,
      haltReason: 'Расширенное поле запускается через постоянный runtime. Нажмите «Сбросить».',
    };
  const parsed = parseRoboticsWorldDocument(world);
  if (!parsed.ok) return { ...state, haltReason: parsed.message };
  const invalid = validateRuntime(world, state);
  if (invalid) return { ...state, haltReason: invalid };
  if (!Number.isSafeInteger(frame.atMicroseconds) || frame.atMicroseconds < state.atMicroseconds)
    return { ...state, haltReason: 'Время электроники изменилось. Сбросьте запуск робота.' };
  if (!Number.isFinite(frame.leftRpm) || !Number.isFinite(frame.rightRpm))
    return { ...state, haltReason: 'Ядро не предоставило корректные обороты обоих моторов.' };
  // Bound a single untrusted observation, never total driving time.
  if (
    frame.atMicroseconds - state.atMicroseconds >
    ROBOTICS_PHYSICS_LIMITS.stepMicroseconds * ROBOTICS_PHYSICS_LIMITS.iterationsPerAdvance
  )
    return { ...state, haltReason: 'Слишком большой интервал между кадрами физики.' };
  const metresPerRpmSecond = (2 * Math.PI * world.robot.wheelRadiusMeters) / 60;
  if (
    [state.leftRpm, state.rightRpm, frame.leftRpm, frame.rightRpm].some(
      (rpm) =>
        Math.abs(rpm * metresPerRpmSecond) > ROBOTICS_PHYSICS_LIMITS.wheelSpeedMetersPerSecond,
    )
  )
    return {
      ...state,
      haltReason:
        'Обороты моторов превышают предел скорости физического профиля (5 м/с на колесе).',
    };
  if (frame.atMicroseconds === state.atMicroseconds)
    return state.atMicroseconds === 0 || firstAfterStop
      ? { ...state, leftRpm: frame.leftRpm, rightRpm: frame.rightRpm }
      : state;

  const duration = frame.atMicroseconds - state.atMicroseconds;
  const step = ROBOTICS_PHYSICS_LIMITS.stepMicroseconds;
  let cursor = state.atMicroseconds;
  let physicsAtMicroseconds = state.physicsAtMicroseconds;
  let pendingLeftMeters = state.pendingLeftMeters;
  let pendingRightMeters = state.pendingRightMeters;
  let course = state.course;
  let pose = state.pose;
  let balls = state.balls;
  let haltReason: string | null = null;
  let iterationBudget: number = ROBOTICS_PHYSICS_LIMITS.iterationsPerAdvance;
  const trail = [...state.trail];
  while (cursor < frame.atMicroseconds) {
    const end = Math.min(frame.atMicroseconds, physicsAtMicroseconds + step);
    const middleFraction = ((cursor + end) / 2 - state.atMicroseconds) / duration;
    const seconds = (end - cursor) / 1_000_000;
    pendingLeftMeters +=
      (state.leftRpm + (frame.leftRpm - state.leftRpm) * middleFraction) *
      metresPerRpmSecond *
      seconds;
    pendingRightMeters +=
      (state.rightRpm + (frame.rightRpm - state.rightRpm) * middleFraction) *
      metresPerRpmSecond *
      seconds;
    cursor = end;
    if (cursor !== physicsAtMicroseconds + step) continue;
    const tickSeconds = step / 1_000_000;
    const result = stepRoboticsPhysics(
      world,
      pose,
      balls,
      {
        linearMetersPerSecond: (pendingLeftMeters + pendingRightMeters) / (2 * tickSeconds),
        angularRadiansPerSecond:
          (pendingRightMeters - pendingLeftMeters) / (world.robot.wheelTrackMeters * tickSeconds),
      },
      tickSeconds,
      iterationBudget,
    );
    iterationBudget -= result.iterations;
    if (result.haltReason) {
      haltReason = result.haltReason;
      break;
    }
    if (course) course = crossCourse(world, course, pose, result.pose, physicsAtMicroseconds, end);
    pose = result.pose;
    balls = result.balls;
    physicsAtMicroseconds += step;
    pendingLeftMeters = 0;
    pendingRightMeters = 0;
    const last = trail[trail.length - 1];
    if (Math.hypot(pose.xMeters - last.xMeters, pose.yMeters - last.yMeters) >= 0.005) {
      trail.push(pose);
      if (trail.length > 800) trail.shift();
    }
  }
  return {
    pose,
    ...(course ? { course } : {}),
    balls,
    atMicroseconds: frame.atMicroseconds,
    physicsAtMicroseconds,
    pendingLeftMeters: haltReason ? 0 : pendingLeftMeters,
    pendingRightMeters: haltReason ? 0 : pendingRightMeters,
    leftRpm: frame.leftRpm,
    rightRpm: frame.rightRpm,
    trail,
    haltReason,
  };
}

/** Studio transducers can sample a cone. The circuit and geometric probes remain axial. */
export function measureRoboticsDistance(
  world: RoboticsWorldDocument,
  pose: RoboticsPose,
  runtimeBalls?: readonly RoboticsBallState[],
  runtimeBodies?: readonly RoboticsRigidBodyState[],
  mountHeight?: number,
  chassis?: RoboticsWorldState['chassis'],
  aperture = false,
): RoboticsDistanceMeasurement {
  const invalid = (message: string): RoboticsDistanceMeasurement => ({
    status: 'invalid',
    message,
    origin: null,
    hit: null,
  });
  if (!validPose(pose)) return invalid('Некорректное положение датчика.');
  const spatial = world.physicsProfile === 'rigid-body-3d-v1';
  const robot = world.robot;
  const heading = pose.headingRadians + robot.sensorHeadingRadians;
  const yaw = robot.sensorHeadingRadians;
  const ray = sensorRay(
    pose,
    spatial && mountHeight !== undefined ? chassis : undefined,
    robot.wheelRadiusMeters,
    spatial ? world.field.obstacles : [],
    {
      x: robot.sensorForwardMeters,
      y: robot.sensorLateralMeters,
      z: mountHeight ?? Math.max(0.03, robot.wheelRadiusMeters),
    },
    { x: Math.cos(yaw), y: Math.sin(yaw), z: 0 },
  );
  const { dx, dy, dz, z: height } = ray;
  const spatialMount = spatial && mountHeight !== undefined;
  const origin = { xMeters: ray.x, yMeters: ray.y, ...(spatialMount ? { zMeters: height } : {}) };
  if (
    ![
      origin.xMeters,
      origin.yMeters,
      heading,
      dx,
      dy,
      dz,
      height,
      world.field.widthMeters,
      world.field.heightMeters,
    ].every(Number.isFinite)
  )
    return invalid('Некорректная геометрия датчика или поля.');
  if (
    (world.field.border !== false || !isRoboticsWorldV3(world)) &&
    (origin.xMeters < 0 ||
      origin.xMeters > world.field.widthMeters ||
      origin.yMeters < 0 ||
      origin.yMeters > world.field.heightMeters)
  )
    return { status: 'invalid', message: 'Датчик находится за границей поля.', origin, hit: null };
  const beam = spatialMount && aperture ? ultrasound(ray, world.field.obstacles) : undefined;
  const candidates: number[] = [];
  function boundary(distance: number) {
    const z = height + dz * distance;
    if (!spatial || (z >= 0 && z <= 4)) candidates.push(distance);
  }
  if (world.field.border !== false || !isRoboticsWorldV3(world)) {
    if (isRoboticsWorldV3(world) && isRoundTable(world.field)) {
      const hit = roundRay(world.field, origin.xMeters, origin.yMeters, dx, dy);
      if (hit !== undefined) boundary(hit);
    } else {
      if (dx > 1e-12) boundary((world.field.widthMeters - origin.xMeters) / dx);
      else if (dx < -1e-12) boundary(-origin.xMeters / dx);
      if (dy > 1e-12) boundary((world.field.heightMeters - origin.yMeters) / dy);
      else if (dy < -1e-12) boundary(-origin.yMeters / dy);
    }
  }
  if (spatial) {
    const echo = staticEcho(ray, world.field.obstacles);
    if (Number.isFinite(echo)) candidates.push(echo);
  } else
    for (const rectangle of obstacleFootprints(world.field.obstacles)) {
      const distance = roboticsRayWall(origin, dx, dy, rectangle);
      if (distance !== null) candidates.push(distance);
    }
  const definitions = world.field.balls;
  if (runtimeBalls !== undefined && !Array.isArray(runtimeBalls))
    return invalid('Некорректный набор предметов датчика.');
  const positions = runtimeBalls ?? definitions;
  if (positions.length !== definitions.length)
    return invalid('Набор предметов датчика не соответствует сцене.');
  const byId = new Map(definitions.map((ball) => [ball.id, ball]));
  const seen = new Set<string>();
  for (const position of positions) {
    if (!position) return invalid('Некорректное положение предмета для датчика.');
    const ball = byId.get(position.id);
    if (
      !ball ||
      seen.has(position.id) ||
      ![position.xMeters, position.yMeters, ball.radiusMeters].every(Number.isFinite) ||
      ball.radiusMeters <= 0
    )
      return invalid('Некорректное положение предмета для датчика.');
    seen.add(position.id);
    if (beam) {
      const transform = (position as RoboticsBallState).spatial;
      beam.target(
        position.xMeters,
        position.yMeters,
        transform?.centerZMeters ?? spatialBottom(world, ball) + ball.radiusMeters,
        ball.radiusMeters,
        (r) => spatialEcho(world, origin, r.dx, r.dy, height, ball, position, transform, r.dz),
      );
    }
    const distance = spatial
      ? spatialEcho(
          world,
          origin,
          dx,
          dy,
          height,
          ball,
          position,
          (position as RoboticsBallState).spatial,
          dz,
        )
      : roboticsRayBall(origin, dx, dy, position, ball.radiusMeters);
    if (distance !== null) candidates.push(distance);
  }
  const bodyDefinitions = world.field.bodies ?? [];
  const bodyPositions = runtimeBodies ?? bodyDefinitions;
  if (!Array.isArray(bodyPositions) || bodyPositions.length !== bodyDefinitions.length)
    return invalid('Набор предметов датчика не соответствует сцене.');
  const bodyById = new Map(bodyDefinitions.map((body) => [body.id, body]));
  const seenBodies = new Set<string>();
  for (const position of bodyPositions) {
    const body = bodyById.get(position?.id);
    if (
      !body ||
      seenBodies.has(position.id) ||
      ![position.xMeters, position.yMeters, position.headingRadians].every(Number.isFinite)
    )
      return invalid('Некорректное положение предмета для датчика.');
    seenBodies.add(position.id);
    if (beam) {
      const transform = (position as RoboticsRigidBodyState).spatial;
      const radius =
        body.kind === 'can'
          ? Math.hypot(body.radiusMeters, body.heightMeters / 2)
          : Math.hypot(body.widthMeters, body.depthMeters, body.heightMeters) / 2;
      beam.target(
        position.xMeters,
        position.yMeters,
        transform?.centerZMeters ?? spatialBottom(world, body) + bodyExtents(body).z,
        radius,
        (r) => spatialEcho(world, origin, r.dx, r.dy, height, body, position, transform, r.dz),
      );
    }
    const distance = spatial
      ? spatialEcho(
          world,
          origin,
          dx,
          dy,
          height,
          body,
          position,
          (position as RoboticsRigidBodyState).spatial,
          dz,
        )
      : body.kind === 'can'
        ? roboticsRayBall(origin, dx, dy, position, body.radiusMeters)
        : roboticsRayWall(origin, dx, dy, {
            id: body.id,
            xMeters: position.xMeters - body.widthMeters / 2,
            yMeters: position.yMeters - body.depthMeters / 2,
            widthMeters: body.widthMeters,
            heightMeters: body.depthMeters,
            headingRadians: position.headingRadians,
          });
    if (distance !== null) candidates.push(distance);
  }
  const side = beam?.echo();
  const offAxis = side && side.length < Math.min(...candidates) ? side : undefined;
  if (offAxis) candidates.push(offAxis.length);
  if (isRoboticsWorldV3(world) && !candidates.length)
    return { status: 'no-echo', message: 'Луч направлен за пределы поля.', origin, hit: null };
  const distanceMeters = Math.min(...candidates);
  if (!Number.isFinite(distanceMeters))
    return {
      status: 'invalid',
      message: 'Не найдено корректное попадание луча датчика.',
      origin,
      hit: null,
    };
  const path = offAxis?.best ?? ray;
  const hit = {
    xMeters: origin.xMeters + path.dx * distanceMeters,
    yMeters: origin.yMeters + path.dy * distanceMeters,
    ...(spatialMount ? { zMeters: height + path.dz * distanceMeters } : {}),
  };
  if (distanceMeters < 0.02 || distanceMeters > 4)
    return {
      status: isRoboticsWorldV3(world) ? 'no-echo' : 'out-of-range',
      message: isRoboticsWorldV3(world)
        ? 'HC-SR04 не получает эхо: отражатель вне диапазона 0,02–4,00 м.'
        : 'Расстояние вне диапазона HC-SR04: 0,02–4,00 м. Опыт приостановлен.',
      origin,
      hit,
      distanceMeters,
    };
  return {
    status: 'ok',
    distanceMeters,
    origin,
    hit,
    ...(offAxis ? { axis: [dx, dy, dz] as const } : {}),
  };
}
