import type {
  RoboticsBall,
  RoboticsBody,
  RoboticsPose,
  RoboticsWorldDocument,
} from './world-document.js';
import { roboticsBodyRectangle } from './world-geometry-v3.js';
import {
  ballBoundaryGap,
  circleRectangle,
  findRoboticsCollision,
  rectangleBoundaryGap,
  robotRectangle,
  robotEnvelope,
  spatialBottom,
  wallRectangle,
  type Rectangle,
} from './world-physics.js';
import { intersectsTerrain, obstacleFootprints } from './world-terrain.js';
import { bodyExtents, bodyRotation, intersectsBody, rotationAngles, tilted } from './world-tilt.js';

type Prop = RoboticsBall | RoboticsBody;
type Footprint = Rectangle | { x: number; y: number; radius: number };
const wrap = (radians: number) => Math.atan2(Math.sin(radians), Math.cos(radians));
const epsilon = 1e-8;

function shape(item: Prop): Footprint {
  const x = item.xMeters,
    y = item.yMeters;
  if ('kind' in item && tilted(item)) {
    const { x: halfX, y: halfY } = bodyExtents(item);
    return { x, y, halfX, halfY, angle: 0 };
  }
  return 'radiusMeters' in item ? { x, y, radius: item.radiusMeters } : roboticsBodyRectangle(item);
}

function span(rect: Rectangle, x: number, y: number) {
  const c = Math.cos(rect.angle),
    s = Math.sin(rect.angle);
  return rect.halfX * Math.abs(c * x + s * y) + rect.halfY * Math.abs(c * y - s * x);
}

// Minimum horizontal correction for the same footprints as the document validator.
// The hand acts as a kinematic driver. Motor forces and inertia belong to the runtime.
function contact(a: Footprint, b: Footprint) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const reach =
    ('radius' in a ? a.radius : a.halfX + a.halfY) + ('radius' in b ? b.radius : b.halfX + b.halfY);
  if (Math.abs(dx) >= reach || Math.abs(dy) >= reach) return;
  if ('radius' in b) {
    if ('radius' in a) {
      const length = Math.hypot(dx, dy),
        depth = a.radius + b.radius - length;
      if (depth > epsilon)
        return { nx: length ? dx / length : 1, ny: length ? dy / length : 0, depth };
    } else {
      const hit = circleRectangle({ xMeters: b.x, yMeters: b.y }, b.radius, a);
      if (hit.gap < -epsilon) return { nx: hit.nx, ny: hit.ny, depth: -hit.gap };
    }
    return;
  }
  if ('radius' in a) {
    const hit = circleRectangle({ xMeters: a.x, yMeters: a.y }, a.radius, b);
    if (hit.gap < -epsilon) return { nx: -hit.nx, ny: -hit.ny, depth: -hit.gap };
    return;
  }
  let depth = Infinity,
    nx = 0,
    ny = 0;
  for (const angle of [a.angle, b.angle]) {
    const c = Math.cos(angle),
      s = Math.sin(angle);
    for (const [x, y] of [
      [c, s],
      [-s, c],
    ]) {
      const centre = dx * x + dy * y;
      const overlap = span(a, x, y) + span(b, x, y) - Math.abs(centre);
      if (overlap <= epsilon) return;
      if (overlap < depth) {
        depth = overlap;
        nx = centre < 0 ? -x : x;
        ny = centre < 0 ? -y : y;
      }
    }
  }
  return { nx, ny, depth };
}

function overlapsAtHeight(world: RoboticsWorldDocument, a: Prop, b: Prop) {
  if (world.physicsProfile !== 'rigid-body-3d-v1') return true;
  const az = spatialBottom(world, a),
    bz = spatialBottom(world, b);
  // Match the validator: standing bodies use vertical spans, tilted solids use full contact.
  if ('kind' in a && tilted(a)) return intersectsBody(a, b, az, bz);
  if ('kind' in b && tilted(b)) return intersectsBody(b, a, bz, az);
  if ('kind' in a || 'kind' in b) {
    return (
      az + ('kind' in a ? a.heightMeters : 2 * a.radiusMeters) > bz + epsilon &&
      bz + ('kind' in b ? b.heightMeters : 2 * b.radiusMeters) > az + epsilon
    );
  }
  return (
    Math.hypot(
      a.xMeters - b.xMeters,
      a.yMeters - b.yMeters,
      az + a.radiusMeters - bz - b.radiusMeters,
    ) <
    a.radiusMeters + b.radiusMeters - epsilon
  );
}

// A projected overlap bounds the travel needed to clear a contact. For a sphere
// above the deck, unequal spheres or tilted solids it can be centimetres too
// large. Resolve only the actual overlap before rolling the painted surface.
function spatialPush(
  item: Prop,
  hit: { nx: number; ny: number; depth: number },
  overlaps: (probe: Prop) => boolean,
  stepX: number,
  stepY: number,
) {
  const touching = (s: number) =>
    overlaps({ ...item, xMeters: item.xMeters + hit.nx * s, yMeters: item.yMeters + hit.ny * s });
  let low = 0,
    high = hit.depth;
  // A tilted corner can make the projected normal almost tangent to the
  // actual face. Follow the pusher if that clears it in less travel.
  const step = Math.hypot(stepX, stepY);
  if (
    high > step + 1e-7 &&
    touching(step + 1e-7) &&
    !overlaps({ ...item, xMeters: item.xMeters + stepX, yMeters: item.yMeters + stepY })
  )
    return displaced(item, stepX, stepY, true);
  // Flat faces usually need the full correction, even in a spatial scene.
  if (high > 1e-7 && !touching(high - 1e-7)) {
    for (let i = 0; i < 24 && high - low > epsilon; i++) {
      const mid = (low + high) / 2;
      if (touching(mid)) low = mid;
      else high = mid;
    }
  }
  return displaced(item, (high + epsilon) * hit.nx, (high + epsilon) * hit.ny, true);
}

function displaced(item: Prop, dx: number, dy: number, spatial: boolean): Prop {
  const next = { ...item, xMeters: item.xMeters + dx, yMeters: item.yMeters + dy };
  if ('kind' in item || !spatial) return next;
  // The painted surface rolls about the field axis perpendicular to the horizontal travel.
  const distance = Math.hypot(dx, dy);
  const angle = distance / (2 * item.radiusMeters);
  const u = (-dy * Math.sin(angle)) / distance,
    v = (dx * Math.sin(angle)) / distance,
    t = Math.cos(angle);
  const [x, y, z, w] = bodyRotation(item);
  return {
    ...next,
    ...rotationAngles([
      t * x + u * w + v * z,
      t * y + v * w - u * z,
      t * z + u * y - v * x,
      t * w - u * x - v * y,
    ]),
  };
}

/** Advance one pointer segment, returning an immutable editor draft. Use the
 * last draft for the next segment so backing away never pulls an object back.
 * The caller commits the whole gesture once (or discards it on cancellation). */
export function sweepEditorRobot(
  world: RoboticsWorldDocument,
  target: RoboticsPose,
): RoboticsWorldDocument {
  const { field, initialPose: start } = world;
  if (field.robotEditLocked) return world;
  const dx = target.xMeters - start.xMeters,
    dy = target.yMeters - start.yMeters,
    da = wrap(target.headingRadians - start.headingRadians);
  if (![dx, dy, da].every(Number.isFinite)) return world;
  const chassis = robotRectangle(world, start);
  const reach = Math.hypot(chassis.halfX, chassis.halfY);
  const travel = Math.hypot(dx, dy) + Math.abs(da) * reach;
  if (travel < 1e-12 || Math.abs(dx) > field.widthMeters || Math.abs(dy) > field.heightMeters)
    return world;
  // Scan the path once. Distant walls need no repeated SAT or terrain queries per pointer event.
  const nearby = field.obstacles.filter((wall) => {
    const range =
      reach + Math.hypot(wall.widthMeters, wall.heightMeters, wall.verticalHeightMeters ?? 0.1) / 2;
    const x = wall.xMeters + wall.widthMeters / 2,
      y = wall.yMeters + wall.heightMeters / 2;
    return (
      x >= Math.min(start.xMeters, target.xMeters) - range &&
      x <= Math.max(start.xMeters, target.xMeters) + range &&
      y >= Math.min(start.yMeters, target.yMeters) - range &&
      y <= Math.max(start.yMeters, target.yMeters) + range
    );
  });
  const spatial = world.physicsProfile === 'rigid-body-3d-v1';
  // A raised deck can depend on an approach outside the current pointer segment.
  const route =
    spatial && nearby.some((wall) => wall.baseHeightMeters)
      ? world
      : { ...world, field: { ...field, obstacles: nearby } };
  const walls = spatial ? [] : obstacleFootprints(field.obstacles).map(wallRectangle);
  const original: Prop[] = [...field.balls, ...(field.bodies ?? [])];
  let props = original,
    shapes = props.map(shape),
    pose = start;

  function advance(t: number) {
    const dest = {
      xMeters: t === 1 ? target.xMeters : start.xMeters + t * dx,
      yMeters: t === 1 ? target.yMeters : start.yMeters + t * dy,
      headingRadians: da === 0 ? start.headingRadians : wrap(start.headingRadians + t * da),
    };
    if (findRoboticsCollision(route, dest)) return false;
    const chassis = spatial && props.length ? robotEnvelope(world, dest) : null;
    const robot = chassis?.footprint ?? robotRectangle(world, dest);
    function contactsChassis(item: Prop) {
      if (!chassis) return true;
      return intersectsBody(chassis.body, item, chassis.bottom, spatialBottom(world, item));
    }
    const queue = [-1];
    let next = props,
      footprints = shapes;
    for (let q = 0; q < queue.length; q++) {
      // A wedged chain must stop the hand instead of oscillating between neighbours.
      if (q > props.length * 3) return false;
      const from = queue[q],
        pusher = from < 0 ? robot : footprints[from];
      if (from >= 0 && contact(robot, pusher) && contactsChassis(next[from])) return false;
      for (let i = 0; i < next.length; i++) {
        if (i === from) continue;
        const item = next[i],
          hit = contact(pusher, footprints[i]);
        if (!hit) continue;
        const overlaps = (probe: Prop) =>
          from < 0 ? contactsChassis(probe) : overlapsAtHeight(world, next[from], probe);
        if (!overlaps(item)) continue;
        if (item.editLocked || ('kind' in item && item.kind === 'box' && item.fixed)) return false;
        const previous = from < 0 ? pose : props[from];
        const moved = spatial
          ? spatialPush(
              item,
              hit,
              overlaps,
              pusher.x - previous.xMeters,
              pusher.y - previous.yMeters,
            )
          : displaced(item, (hit.depth + epsilon) * hit.nx, (hit.depth + epsilon) * hit.ny, false);
        const projected = shape(moved);
        if (
          ('radius' in projected
            ? ballBoundaryGap(world, moved, projected.radius)
            : rectangleBoundaryGap(world, projected)) < -epsilon
        )
          return false;
        if (
          spatial
            ? intersectsTerrain(field.obstacles, moved, spatialBottom(world, moved))
            : walls.some((wall) => contact(wall, projected))
        )
          return false;
        if (next === props) {
          next = props.slice();
          footprints = shapes.slice();
        }
        next[i] = moved;
        footprints[i] = projected;
        queue.push(i);
      }
    }
    pose = dest;
    props = next;
    shapes = footprints;
    return true;
  }

  // Six millimetres also bounds travel at the outermost corner on a turn.
  const count = Math.ceil(travel / 0.006);
  for (let i = 1; i <= count; i++) {
    if (advance(i / count)) continue;
    let low = (i - 1) / count,
      high = i / count;
    for (let j = 0; j < 9; j++) {
      const mid = (low + high) / 2;
      if (advance(mid)) low = mid;
      else high = mid;
    }
    break;
  }
  if (pose === start) return world;
  if (props === original) return { ...world, initialPose: pose };
  const balls = field.balls.map((_, i) => props[i] as RoboticsBall);
  const bodies = field.bodies?.map((_, i) => props[balls.length + i] as RoboticsBody);
  return { ...world, initialPose: pose, field: { ...field, balls, ...(bodies && { bodies }) } };
}
