import type { RoboticsRectObstacle } from './world-document.js';

export const archSideWidth = (width: number) => Math.min(0.024, width * 0.08);

/** Planar contacts include the two jambs, never the clear opening or a road surface. */
export function obstacleFootprints(walls: readonly RoboticsRectObstacle[]): RoboticsRectObstacle[] {
  return walls.flatMap((wall) => {
    const variant = wall.appearance?.variantId;
    if (
      variant === 'ramp-30' ||
      variant === 'hill-30' ||
      variant === 'platform-30' ||
      variant === 'cup-support'
    )
      return [];
    if (variant !== 'arch-garage') return [wall];
    const a = wall.headingRadians ?? 0;
    const width = archSideWidth(wall.widthMeters);
    const delta = (wall.widthMeters - width) / 2;
    return [-1, 1].map((side) => ({
      ...wall,
      widthMeters: width,
      xMeters: wall.xMeters + delta * (1 + side * Math.cos(a)),
      yMeters: wall.yMeters + side * delta * Math.sin(a),
    }));
  });
}

/** Sample the highest reachable deck in the same XY frame as the contact solver.
 * A bridge above the current axle must not raise a vehicle passing underneath. */
export function terrainHeight(
  walls: readonly RoboticsRectObstacle[],
  x: number,
  y: number,
  reference = 0,
) {
  let top = 0;
  for (const wall of walls) {
    const type = wall.appearance?.variantId;
    if (
      type !== 'ramp-30' &&
      type !== 'hill-30' &&
      type !== 'platform-30' &&
      type !== 'cup-support'
    )
      continue;
    const base = wall.baseHeightMeters ?? 0;
    const dx = x - wall.xMeters - wall.widthMeters / 2,
      dy = y - wall.yMeters - wall.heightMeters / 2;
    const a = wall.headingRadians ?? 0,
      c = Math.cos(a),
      s = Math.sin(a);
    const u = dx * c + dy * s,
      v = (dy * c - dx * s) / wall.heightMeters;
    if (Math.abs(u) > wall.widthMeters / 2 + 1e-8 || Math.abs(v) > 0.50000001) continue;
    const height =
      base +
      (wall.verticalHeightMeters ?? 0) *
        (type === 'ramp-30' ? Math.min(1, 0.5 + v) : type === 'hill-30' ? 1 - 2 * Math.abs(v) : 1);
    if (height <= reference + 0.065) top = Math.max(top, height);
  }
  return top;
}

// Shared finite collision/sensing geometry, including both faces of hills.
export function* spatialObstacles(obstacles: readonly RoboticsRectObstacle[]) {
  const box = (
    x: number,
    y: number,
    z: number,
    width: number,
    depth: number,
    height: number,
    angle = 0,
    incline = 0,
    road = false,
  ) => ({ x, y, z, width, depth, height, angle, incline, road });
  for (const o of obstacleFootprints(obstacles)) {
    const dz = o.verticalHeightMeters ?? 0.1;
    yield box(
      o.xMeters + o.widthMeters / 2,
      o.yMeters + o.heightMeters / 2,
      (o.baseHeightMeters ?? 0) + dz / 2,
      o.widthMeters,
      o.heightMeters,
      dz,
      o.headingRadians,
    );
  }
  for (const o of obstacles) {
    const type = o.appearance?.variantId;
    const rise = o.verticalHeightMeters ?? 0,
      base = o.baseHeightMeters ?? 0,
      angle = o.headingRadians ?? 0;
    const x = o.xMeters + o.widthMeters / 2,
      y = o.yMeters + o.heightMeters / 2;
    if (type === 'platform-30' || type === 'cup-support')
      yield box(x, y, base + rise / 2, o.widthMeters, o.heightMeters, rise, angle, 0, true);
    if (type !== 'ramp-30' && type !== 'hill-30') continue;
    const n = type === 'hill-30' ? 2 : 1,
      depth = o.heightMeters / n;
    for (let i = 0; i < n; i++) {
      const tilt = (i === 0 ? 1 : -1) * Math.atan2(rise, depth);
      const shift = (i + 0.5 - n / 2) * depth + 0.005 * Math.sin(tilt);
      yield box(
        x - Math.sin(angle) * shift,
        y + Math.cos(angle) * shift,
        base + rise / 2 - 0.005 * Math.cos(tilt),
        o.widthMeters,
        Math.hypot(depth, rise),
        0.01,
        angle,
        tilt,
        true,
      );
    }
  }
}
