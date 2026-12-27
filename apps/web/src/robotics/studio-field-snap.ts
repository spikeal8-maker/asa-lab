import {
  bodyRotation,
  tilted,
  type RoboticsBall,
  type RoboticsBody,
  type RoboticsPoint,
  type RoboticsRectObstacle,
  type RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';
import { Vector3, Quaternion } from 'three';

type Solid = RoboticsBody | RoboticsBall | RoboticsRectObstacle;
type Field = RoboticsWorldDocument['field'];
type Pair = readonly [number, number];

function centerOffset(item?: Solid): Pair {
  return item && !('kind' in item) && !('radiusMeters' in item)
    ? [item.widthMeters / 2, item.heightMeters / 2]
    : [0, 0];
}

// Extreme point of the moving footprint opposite a neighbour's outward
// normal and the interval of contact along that edge. A vertex has zero span.
function support(
  item: Solid,
  nx: number,
  ny: number,
): { distance: number; offset: number; span: number } {
  if ('radiusMeters' in item && (!('kind' in item) || !tilted(item)))
    return { distance: item.radiusMeters, offset: 0, span: 0 };
  const q =
    'kind' in item
      ? new Quaternion(...bodyRotation(item))
      : new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), item.headingRadians ?? 0);
  const local = new Vector3(nx, ny, 0).applyQuaternion(q.clone().invert());
  const tangent = new Vector3(-ny, nx, 0).applyQuaternion(q.invert());
  let distance = 0,
    offset = 0,
    span = 0;
  function add(half: number, dot: number, along: number) {
    distance += Math.abs(dot) * half;
    if (Math.abs(dot) < 1e-8) span += Math.abs(along) * half;
    else offset -= Math.sign(dot) * along * half;
  }
  if ('kind' in item && item.kind === 'can') {
    const length = Math.hypot(local.x, local.y);
    distance = item.radiusMeters * length;
    if (length > 1e-8)
      offset = (-item.radiusMeters * (local.x * tangent.x + local.y * tangent.y)) / length;
    else span = item.radiusMeters;
  } else if ('widthMeters' in item) {
    add(item.widthMeters / 2, local.x, tangent.x);
    add(('depthMeters' in item ? item.depthMeters : item.heightMeters) / 2, local.y, tangent.y);
  }
  if ('kind' in item) add(item.heightMeters / 2, local.z, tangent.z);
  return { distance, offset, span };
}

/** Match Studio VS/HK in Lab's lower-left coordinates. Snap to one point
 * inside a disk, never round the two axes independently. */
export function snapFieldPoint(
  field: Field,
  point: RoboticsPoint,
  radius: number,
  moving?: Solid,
  step = field.gridMeters,
): RoboticsPoint {
  if (!(radius > 0)) return point;
  const [ox, oy] = centerOffset(moving);
  const x = point.xMeters + ox,
    y = point.yMeters + oy;
  let best = point,
    limit = radius + 1e-10;
  function consider(dx: number, dy: number) {
    const norm = Math.hypot(dx, dy);
    if (norm > limit) return;
    const px = x + dx,
      py = y + dy;
    if (px < 0 || py < 0 || px > field.widthMeters || py > field.heightMeters) return;
    best = { xMeters: px - ox, yMeters: py - oy };
    limit = norm + 1e-10;
  }
  const along = (at: number, phase: number) =>
    Math.round(at / step - phase) * step + phase * step - at;
  if (
    ox &&
    moving &&
    'widthMeters' in moving &&
    Math.abs(Math.sin(2 * (moving.headingRadians ?? 0))) < 0.001
  ) {
    const horizontal = Math.abs(Math.sin(moving.headingRadians ?? 0)) < 0.001;
    consider(along(x, horizontal ? 0.5 : 0), along(y, horizontal ? 0 : 0.5));
  } else {
    for (const phase of [0.5, 0]) consider(along(x, phase), along(y, phase));
  }
  if (!moving) return best;
  const reach =
    'radiusMeters' in moving
      ? moving.radiusMeters + ('kind' in moving ? moving.heightMeters / 2 : 0)
      : Math.hypot(
          moving.widthMeters,
          moving.heightMeters,
          'depthMeters' in moving ? moving.depthMeters : 0,
        ) / 2;
  for (const item of [...field.obstacles, ...(field.bodies ?? [])]) {
    if (item === moving || ('kind' in item && (item.kind === 'can' || tilted(item)))) continue;
    const [u, v] = centerOffset(item),
      dx = x - item.xMeters - u,
      dy = y - item.yMeters - v;
    const a = item.widthMeters / 2,
      b = ('depthMeters' in item ? item.depthMeters : item.heightMeters) / 2;
    if (Math.hypot(dx, dy) > reach + Math.hypot(a, b) + limit) continue;
    const yaw = item.headingRadians ?? 0,
      c = Math.cos(yaw),
      s = Math.sin(yaw);
    for (const [nx, ny, extent, length] of [
      [c, s, a, b],
      [-c, -s, a, b],
      [-s, c, b, a],
      [s, -c, b, a],
    ] as const) {
      const gap = dx * nx + dy * ny - extent;
      if (gap < -limit || gap > reach + limit) continue;
      const hit = support(moving, nx, ny);
      const normal = hit.distance - gap;
      const projection = dy * nx - dx * ny + hit.offset;
      const half = length + hit.span;
      const side = Math.max(-half, Math.min(half, projection)) - projection;
      consider(nx * normal - ny * side, ny * normal + nx * side);
    }
  }
  return best;
}
