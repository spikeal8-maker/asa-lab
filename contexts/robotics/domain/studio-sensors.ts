import type { RoboticsPose, RoboticsRectObstacle } from './world-document.js';
import type { SpatialTransform } from './world-physics.js';
import { chassisFrameHeight, type LocalPoint } from './studio-dynamics.js';
import { spatialObstacles, terrainHeight } from './world-terrain.js';

type Ray = { x: number; y: number; z: number; dx: number; dy: number; dz: number };

// The rendered chassis and physics snapshot use the axle frame. A sensor
// keeps its attachment even on a slope, airborne or lying on its side.
export function sensorRay(
  pose: RoboticsPose,
  chassis: SpatialTransform | undefined,
  radius: number,
  obstacles: readonly RoboticsRectObstacle[],
  mount: LocalPoint,
  direction: LocalPoint,
): Ray {
  const [a, b, c, w] = chassis?.rotation ?? [
    0,
    0,
    Math.sin(pose.headingRadians / 2),
    Math.cos(pose.headingRadians / 2),
  ];
  function rotate({ x, y, z }: LocalPoint) {
    const tx = 2 * (b * z - c * y),
      ty = 2 * (c * x - a * z),
      tz = 2 * (a * y - b * x);
    return {
      x: x + w * tx + b * tz - c * ty,
      y: y + w * ty + c * tx - a * tz,
      z: z + w * tz + a * ty - b * tx,
    };
  }
  const ref = chassisFrameHeight(radius);
  const centre =
    chassis?.centerZMeters ?? ref + terrainHeight(obstacles, pose.xMeters, pose.yMeters);
  const offset = rotate({ ...mount, z: mount.z - ref }),
    d = rotate(direction);
  return {
    x: pose.xMeters + offset.x,
    y: pose.yMeters + offset.y,
    z: centre + offset.z,
    dx: d.x,
    dy: d.y,
    dz: d.z,
  };
}

// Clip the complete ray against the exact same boxes as the contact solver,
// including the inclined underside of a ramp and the top of a low wall.
export function staticEcho(
  ray: Ray,
  obstacles: readonly RoboticsRectObstacle[],
  roadsOnly = false,
) {
  return boxEcho(
    ray,
    spatialObstacles(obstacles),
    roadsOnly,
    ray.dz < -1e-12 ? Math.max(0, -ray.z / ray.dz) : Infinity,
  );
}

function boxEcho(
  ray: Ray,
  boxes: Iterable<ReturnType<typeof spatialObstacles> extends Iterable<infer T> ? T : never>,
  roadsOnly: boolean,
  hit: number,
) {
  for (const box of boxes) {
    if (roadsOnly && !box.road) continue;
    const c = Math.cos(box.angle),
      s = Math.sin(box.angle),
      t = Math.cos(box.incline),
      u = Math.sin(box.incline);
    const x = ray.x - box.x,
      y = ray.y - box.y,
      z = ray.z - box.z;
    const across = c * y - s * x,
      vy = c * ray.dy - s * ray.dx;
    let near = 0,
      far = hit;
    function clip(p: number, v: number, size: number) {
      if (Math.abs(v) < 1e-12) return Math.abs(p) <= size / 2;
      const low = (-size / 2 - p) / v,
        high = (size / 2 - p) / v;
      near = Math.max(near, Math.min(low, high));
      far = Math.min(far, Math.max(low, high));
      return near <= far;
    }
    if (
      clip(c * x + s * y, c * ray.dx + s * ray.dy, box.width) &&
      clip(across * t + z * u, vy * t + ray.dz * u, box.depth) &&
      clip(z * t - across * u, ray.dz * t - vy * u, box.height)
    )
      hit = near;
  }
  return hit;
}

export function floorProbe(
  pose: RoboticsPose,
  chassis: SpatialTransform | undefined,
  radius: number,
  obstacles: readonly RoboticsRectObstacle[],
  mount: LocalPoint,
) {
  const ray = sensorRay(pose, chassis, radius, obstacles, mount, { x: 0, y: 0, z: -1 });
  if (ray.dz >= 0 || ray.z < 0) return;
  const distance = staticEcho(ray, obstacles, true);
  // Conservative working gap for the classroom reflective sensors.
  if (distance > 0.025) return;
  return { xMeters: ray.x + ray.dx * distance, yMeters: ray.y + ray.dy * distance };
}

// Sample the same circular aperture as the visible Studio transducer.
// Two rings plus the projected centre of each target avoid gaps for small,
// distant balls. No random jitter or dependence on the display frame rate.
const tangent = Math.tan(Math.PI / 24);
const ring = [8, 16].flatMap((n) =>
  Array.from({ length: n }, (_, i) => {
    const phi = (2 * Math.PI * i) / n;
    return [(Math.cos(phi) * tangent * n) / 16, (Math.sin(phi) * tangent * n) / 16] as const;
  }),
);
export function ultrasound(axis: Ray, obstacles: readonly RoboticsRectObstacle[]) {
  const { dx, dy, dz } = axis;
  const horizontal = Math.hypot(dx, dy);
  const u = horizontal > 1e-10 ? -dy / horizontal : 1,
    v = horizontal > 1e-10 ? dx / horizontal : 0;
  function tilt(a: number, b: number) {
    const n = 1 / Math.sqrt(1 + a * a + b * b);
    return {
      ...axis,
      dx: (dx + a * u - b * dz * v) * n,
      dy: (dy + a * v + b * dz * u) * n,
      dz: (dz + b * horizontal) * n,
    };
  }
  const rays = ring.map(([a, b]) => tilt(a, b));
  let length = Infinity,
    best = axis;
  function consider(ray: Ray, distance: number | null) {
    if (distance !== null && distance < length) {
      length = distance;
      best = ray;
    }
  }
  // The floor and the artificial perimeter are reference planes measured
  // on axis. Side lobes grazing the floor must not mask a real reflector.
  if (obstacles.length) {
    const boxes = Array.from(spatialObstacles(obstacles));
    for (const ray of rays) consider(ray, boxEcho(ray, boxes, false, length));
  }
  return {
    target(x: number, y: number, z: number, radius: number, cast: (ray: Ray) => number | null) {
      x -= axis.x;
      y -= axis.y;
      z -= axis.z;
      const depth = dx * x + dy * y + dz * z;
      if (depth + radius < 0 || depth - radius > Math.min(4, length)) return;
      const a = u * x + v * y,
        b = horizontal * z - dz * (v * x - u * y);
      const radial = Math.hypot(a, b);
      if (radial > depth * tangent + radius * Math.sqrt(1 + tangent * tangent)) return;
      if (radial > 1e-10) {
        const factor = Math.min(tangent / radial, 1 / Math.max(1e-10, depth));
        const ray = tilt(a * factor, b * factor);
        consider(ray, cast(ray));
      }
      for (const ray of rays) consider(ray, cast(ray));
    },
    echo: () => ({ length, best }),
  };
}
