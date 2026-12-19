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
  let hit = ray.dz < -1e-12 ? Math.max(0, -ray.z / ray.dz) : Infinity;
  for (const box of spatialObstacles(obstacles)) {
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
