import { basis, bodyRotation, bodyExtents, tilted } from './world-tilt.js';
import type {
  RoboticsPose,
  RoboticsPoint,
  RoboticsBall,
  RoboticsRectObstacle,
} from './world-document.js';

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

type Point = { x: number; y: number; z: number };
type Load = RoboticsPoint &
  (Pick<RoboticsBall, 'radiusMeters'> | Parameters<typeof bodyExtents>[0]);
type Face = { n: Point; d: number; indices: number[] };
type Solid = {
  vertices: Point[];
  faces: Face[];
  edges: [Point, Point][];
};
const point = (x: number, y: number, z: number) => ({ x, y, z });
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a: Point, b: Point) => point(a.x - b.x, a.y - b.y, a.z - b.z);
const cross = (a: Point, b: Point) =>
  point(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const norm = (a: Point) => Math.hypot(a.x, a.y, a.z);
const add = (a: Point, b: Point, t = 1) => point(a.x + b.x * t, a.y + b.y * t, a.z + b.z * t);
const scale = (a: Point, t: number) => point(a.x * t, a.y * t, a.z * t);
const zero = point(0, 0, 0);
const epsilon = 1e-9;

function axesOf(item: Parameters<typeof bodyRotation>[0]) {
  const [i, j, k] = basis(bodyRotation(item));
  return [point(...i), point(...j), point(...k)] as const;
}

function prismFaces(count: number) {
  const ring = Array.from({ length: count }, (_, i) => i);
  return [
    ring.slice().reverse(),
    ring.map((i) => i + count),
    ...ring.map((i) => {
      const j = (i + 1) % count;
      return [i, j, j + count, i + count];
    }),
  ];
}

function solid(vertices: Point[], polygons: number[][]): Solid {
  const edges: [Point, Point][] = [];
  const faces = polygons.map((indices) => {
    const a = vertices[indices[0]!]!;
    const raw = cross(sub(vertices[indices[1]!]!, a), sub(vertices[indices[2]!]!, a));
    const n = scale(raw, 1 / norm(raw));
    indices.forEach((v, i) => {
      const w = indices[(i + 1) % indices.length]!;
      if (v < w) edges.push([vertices[v]!, vertices[w]!]);
    });
    return { n, d: dot(n, a), indices };
  });
  return { vertices, faces, edges };
}
function buildTerrain(wall: RoboticsRectObstacle) {
  const w = wall.widthMeters,
    d = wall.heightMeters,
    h = wall.verticalHeightMeters ?? 0.1;
  const type = wall.appearance?.variantId;
  const wedge = type === 'ramp-30' || type === 'hill-30';
  const road = wedge || type === 'platform-30' || type === 'cup-support';
  const rotation = bodyRotation(wall);
  const [i, j, k] = axesOf(wall);
  const rotate = (p: Point) => add(add(scale(i, p.x), j, p.y), k, p.z);
  // Prism stations in the depth/height plane are counterclockwise when viewed from +X.
  function prism(width: number, dx: number, lo: number, hi: number, slope = false) {
    const yz = [point(0, -d / 2, lo), point(0, d / 2, lo)];
    if (slope) yz.push(point(0, type === 'hill-30' ? 0 : d / 2, hi));
    else yz.push(point(0, d / 2, hi), point(0, -d / 2, hi));
    const points = [dx - width / 2, dx + width / 2].flatMap((x) =>
      yz.map((p) => point(x, p.y, p.z)),
    );
    const center = scale(
      points.reduce((sum, p) => add(sum, p), zero),
      1 / points.length,
    );
    return { points, center, polygons: prismFaces(yz.length), width, height: hi - lo, slope };
  }
  const side = archSideWidth(w),
    beam = Math.min(side, h * 0.15);
  const specs =
    type === 'arch-garage'
      ? [
          prism(side, -(w - side) / 2, 0, h - beam),
          prism(side, (w - side) / 2, 0, h - beam),
          prism(w, 0, h - beam, h),
        ]
      : [prism(w, 0, 0, h, wedge)];
  const half = scale(k, h / 2);
  const bottom = Math.min(...specs.flatMap((s) => s.points.map((p) => rotate(p).z)));
  const origin = point(
    wall.xMeters + w / 2 - half.x,
    wall.yMeters + d / 2 - half.y,
    (wall.baseHeightMeters ?? 0) - bottom,
  );
  const parts = specs.map((s) => {
    const center = add(origin, rotate(s.center));
    const local = s.points.map((p) => sub(p, s.center));
    const vertices = s.points.map((p) => add(origin, rotate(p)));
    return {
      ...solid(vertices, s.polygons),
      ...center,
      rotation,
      local,
      width: s.width,
      depth: d,
      height: s.height,
      slope: s.slope,
      road,
    };
  });
  return {
    parts,
    frame: { ...origin, rotation },
    pivot: add(origin, half),
    hull: parts.flatMap((o) => o.vertices),
  };
}

type Terrain = ReturnType<typeof buildTerrain>;
type Part = Terrain['parts'][number];
// World records are immutable. Reuse the same planes for every floor texel and transducer ray.
const cache = new WeakMap<RoboticsRectObstacle, Terrain>();
function terrain(o: RoboticsRectObstacle) {
  let entry = cache.get(o);
  if (!entry) {
    entry = buildTerrain(o);
    cache.set(o, entry);
  }
  return entry;
}
export const terrainParts = (o: RoboticsRectObstacle) => terrain(o).parts;
export const terrainFrame = (o: RoboticsRectObstacle) => terrain(o).frame;
export const terrainPivot = (o: RoboticsRectObstacle) => terrain(o).pivot;
export const terrainHull = (o: RoboticsRectObstacle) => terrain(o).hull;
export function* spatialObstacles(obstacles: readonly RoboticsRectObstacle[]) {
  for (const wall of obstacles) yield* terrainParts(wall);
}

// Clip a finite ray to all the outward half-spaces, including vertical ends and the underside.
export function terrainEcho(
  part: Part,
  ray: Point & { dx: number; dy: number; dz: number },
  limit: number,
) {
  let near = 0,
    far = limit;
  for (const { n, d } of part.faces) {
    const offset = d - dot(n, ray);
    const rate = ray.dx * n.x + ray.dy * n.y + ray.dz * n.z;
    if (Math.abs(rate) < 1e-12) {
      if (offset < -epsilon) return limit;
      continue;
    }
    if (rate < 0) near = Math.max(near, offset / rate);
    else far = Math.min(far, offset / rate);
    if (near > far + epsilon) return limit;
  }
  return Math.min(near, limit);
}

function surfaceAt(part: Part, x: number, y: number) {
  let low = -Infinity,
    high = Infinity,
    normal = zero;
  for (const { n, d } of part.faces) {
    const p = d - n.x * x - n.y * y;
    if (Math.abs(n.z) < 1e-10) {
      if (p < -epsilon) return;
      continue;
    }
    if (n.z < 0) low = Math.max(low, p / n.z);
    else if (p / n.z < high) {
      high = p / n.z;
      normal = n;
    }
    if (low > high + epsilon) return;
  }
  return { height: high, normal, low };
}

// Nominal clearance used when choosing a road rather than the floor below.
const chassisHeight = 0.08;

// The elevated part of a stepped course can have a traversable gap below it.
// Starts are stored as XY only: prefer the uphill route when the ramp toe
// actually meets a solid lower deck. Keep the floor under a detached bridge.
function rampEnd(ramp: RoboticsRectObstacle, sign: 1 | -1) {
  const angle = ramp.headingRadians ?? 0;
  return {
    x: ramp.xMeters + ramp.widthMeters / 2 - (sign * Math.sin(angle) * ramp.heightMeters) / 2,
    y: ramp.yMeters + ramp.heightMeters / 2 + (sign * Math.cos(angle) * ramp.heightMeters) / 2,
  };
}
function continuesDeck(walls: readonly RoboticsRectObstacle[], ramp: RoboticsRectObstacle) {
  const base = ramp.baseHeightMeters ?? 0;
  if (!base || ramp.appearance?.variantId !== 'ramp-30' || tilted(ramp)) return false;
  const { x, y } = rampEnd(ramp, -1);
  return walls.some((wall) => {
    if (wall === ramp || wall.appearance?.variantId !== 'platform-30') return false;
    const support = surfaceAt(terrainParts(wall)[0]!, x, y);
    return !!support && support.low <= epsilon && Math.abs(support.height - base) <= epsilon;
  });
}

// Only a ramp crest meeting the deck at the same elevation is an approach.
// A disconnected raised platform is a ceiling for robots passing below it.
function joinedRoad(walls: readonly RoboticsRectObstacle[], deck: RoboticsRectObstacle) {
  if (deck.appearance?.variantId !== 'platform-30') return continuesDeck(walls, deck);
  if (tilted(deck)) return false;
  const height = (deck.baseHeightMeters ?? 0) + (deck.verticalHeightMeters ?? 0.1);
  return walls.some((ramp) => {
    if (ramp.appearance?.variantId !== 'ramp-30' || tilted(ramp)) return false;
    const base = ramp.baseHeightMeters ?? 0;
    const crest = base + (ramp.verticalHeightMeters ?? 0.1);
    if (Math.abs(crest - height) > epsilon) return false;
    const { x, y } = rampEnd(ramp, 1);
    return (
      !!surfaceAt(terrainParts(deck)[0]!, x, y) &&
      (base < chassisHeight || continuesDeck(walls, ramp))
    );
  });
}

export function overheadPlatform(
  walls: readonly RoboticsRectObstacle[],
  deck: RoboticsRectObstacle,
) {
  return (
    (deck.baseHeightMeters ?? 0) >= chassisHeight - epsilon &&
    terrainParts(deck).some((part) => part.road) &&
    !joinedRoad(walls, deck)
  );
}

export function roadSurface(
  walls: readonly RoboticsRectObstacle[],
  x: number,
  y: number,
  reference = 0,
) {
  let surfaceId: string | null = null;
  let height = 0,
    normal = point(0, 0, 1);
  for (const wall of walls)
    for (const part of terrainParts(wall)) {
      if (!part.road) continue;
      const hit = surfaceAt(part, x, y);
      if (!hit || hit.height < height || hit.normal.z < 1e-8) continue;
      if (Number.isFinite(reference) && tilted(wall)) {
        // A bank can rise above the normal step limit while its underside still
        // blocks the chassis. Never start on the thin end of an upright deck.
        const up = point(...basis(part.rotation)[2]);
        if (
          hit.low >= reference + chassisHeight - epsilon ||
          hit.normal.z <= 0.5 ||
          Math.abs(dot(hit.normal, up)) < epsilon
        )
          continue;
      } else if (hit.low >= reference + chassisHeight - epsilon && !joinedRoad(walls, wall)) {
        // The underside determines clearance. A solid deck has no route underneath,
        // regardless of the total height gained along its approach.
        continue;
      }
      height = hit.height;
      normal = hit.normal;
      surfaceId = wall.id;
    }
  return { height, normal, surfaceId };
}

/** A top-down tool sees the upper deck, even when the chassis can pass below it. */
export function surfaceAtPoint(walls: readonly RoboticsRectObstacle[], position: RoboticsPoint) {
  return roadSurface(walls, position.xMeters, position.yMeters, Infinity).surfaceId;
}

/** Older drawings had no support and followed the height of every obstacle. */
export function markObstacles(
  walls: readonly RoboticsRectObstacle[],
  mark: { readonly surfaceId?: string | null | undefined },
) {
  if (mark.surfaceId === undefined) return walls;
  return mark.surfaceId === null ? [] : walls.filter((wall) => wall.id === mark.surfaceId);
}

export function terrainHeight(
  walls: readonly RoboticsRectObstacle[],
  x: number,
  y: number,
  reference = 0,
) {
  return roadSurface(walls, x, y, reference).height;
}

// Vertical sweep of a sphere against the rounded Minkowski sum. The first
// contact can lie on a finite face, an edge or a vertex (not under the centre).
function sphereBand(part: Part, x: number, y: number, r: number) {
  let low = Infinity,
    high = -Infinity;
  function take(z: number) {
    low = Math.min(low, z);
    high = Math.max(high, z);
  }
  for (const { n, d } of part.faces) {
    if (Math.abs(n.z) < epsilon) continue;
    const z = (d + r - n.x * x - n.y * y) / n.z;
    const hit = add(point(x, y, z), n, -r);
    if (part.faces.every((f) => dot(f.n, hit) <= f.d + epsilon)) take(z);
  }
  for (const p of part.vertices) {
    const rem = r * r - (x - p.x) ** 2 - (y - p.y) ** 2;
    if (rem > 0) {
      const dz = Math.sqrt(rem);
      take(p.z - dz);
      take(p.z + dz);
    }
  }
  for (const [a, b] of part.edges) {
    const e = sub(b, a),
      len = dot(e, e);
    const q = point(x - a.x, y - a.y, 0);
    const u = dot(q, e);
    // Solve distance(line, (x,y,a.z+t))² = r², restricting the projection to the segment.
    const A = (e.x * e.x + e.y * e.y) / len,
      B = (-u * e.z) / len,
      C = dot(q, q) - (u * u) / len - r * r;
    const disc = B * B - A * C;
    if (A < 1e-14 || disc < 0) continue;
    for (const t of [(-B - Math.sqrt(disc)) / A, (-B + Math.sqrt(disc)) / A]) {
      const fraction = (u + e.z * t) / len;
      if (fraction >= 0 && fraction <= 1) take(a.z + t);
    }
  }
  return high > low + epsilon ? { high: high - r, low: low - r } : undefined;
}

function loadSolid(load: Extract<Load, { kind: string }>) {
  const [i, j, k] = axesOf(load);
  const ring =
    load.kind === 'box'
      ? [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ].map(([x, y]) =>
          add(scale(i, (x! * load.widthMeters) / 2), j, (y! * load.depthMeters) / 2),
        )
      : Array.from({ length: 24 }, (_, index) => {
          const a = (index * Math.PI) / 12;
          return add(scale(i, load.radiusMeters * Math.cos(a)), j, load.radiusMeters * Math.sin(a));
        });
  const center = point(load.xMeters, load.yMeters, bodyExtents(load).z);
  return solid(
    [-1, 1].flatMap((sign) =>
      ring.map((p) => add(add(center, p), k, (sign * load.heightMeters) / 2)),
    ),
    prismFaces(ring.length),
  );
}

// Intersect the separating-axis intervals for a purely vertical translation.
// This accounts for a tilted box corner or a can rim overhanging a finite ramp.
function solidBand(part: Part, load: Solid) {
  let low = -Infinity,
    high = Infinity;
  function clip(n: Point) {
    const length = norm(n);
    if (length < 1e-12) return true;
    let a = Infinity,
      b = -Infinity;
    for (const p of part.vertices) {
      const d = dot(n, p);
      a = Math.min(a, d);
      b = Math.max(b, d);
    }
    let u = Infinity,
      v = -Infinity;
    for (const p of load.vertices) {
      const d = dot(n, p);
      u = Math.min(u, d);
      v = Math.max(v, d);
    }
    if (Math.abs(n.z) < epsilon * length)
      return b > u + epsilon * length && v > a + epsilon * length;
    const first = (a - v) / n.z,
      last = (b - u) / n.z;
    low = Math.max(low, Math.min(first, last));
    high = Math.min(high, Math.max(first, last));
    return high > low + epsilon;
  }
  for (const f of part.faces) if (!clip(f.n)) return;
  for (const f of load.faces) if (!clip(f.n)) return;
  for (const [a, b] of part.edges)
    for (const [p, q] of load.edges) if (!clip(cross(sub(b, a), sub(q, p)))) return;
  return { low, high };
}

function* contactBands(walls: readonly RoboticsRectObstacle[], load: Load) {
  const half = 'kind' in load ? bodyExtents(load) : { x: load.radiusMeters, y: load.radiusMeters };
  let body: Solid | undefined;
  for (const wall of walls)
    for (const part of terrainParts(wall)) {
      if (
        part.vertices.every((p) => p.x <= load.xMeters - half.x + epsilon) ||
        part.vertices.every((p) => p.x >= load.xMeters + half.x - epsilon) ||
        part.vertices.every((p) => p.y <= load.yMeters - half.y + epsilon) ||
        part.vertices.every((p) => p.y >= load.yMeters + half.y - epsilon)
      )
        continue;
      const band =
        'kind' in load
          ? solidBand(part, (body ??= loadSolid(load)))
          : sphereBand(part, load.xMeters, load.yMeters, load.radiusMeters);
      if (band) yield { ...band, part, wall };
    }
}
export function terrainBottom(walls: readonly RoboticsRectObstacle[], load: Load) {
  let height = 0;
  for (const { part, high, low, wall } of contactBands(walls, load)) {
    if (!part.road || high <= height) continue;
    // Do not lift an object that fits under a raised bridge.
    if (low > epsilon && !joinedRoad(walls, wall)) continue;
    height = high;
  }
  return height;
}

// Older spatial scenes sometimes saved the surface directly below the
// centre as the base of a finite load. Upgrade only that exact contact on
// the original ramp or hill, never a free height or another obstacle.
export function restoreRampContact<T extends Load & { baseHeightMeters?: number }>(
  walls: readonly RoboticsRectObstacle[],
  load: T,
): T {
  const base = load.baseHeightMeters;
  if (!base || !walls.length) return load;
  for (const wall of walls) {
    const id = wall.appearance?.variantId;
    if ((id !== 'ramp-30' && id !== 'hill-30') || tilted(wall)) continue;
    if (Math.abs(terrainHeight([wall], load.xMeters, load.yMeters) - base) > epsilon) continue;
    const supported = terrainBottom([wall], load);
    if (supported > base + epsilon && supported - base <= 0.005)
      return { ...load, baseHeightMeters: supported };
  }
  return load;
}

export function intersectsTerrain(
  walls: readonly RoboticsRectObstacle[],
  load: Load,
  bottom: number,
) {
  for (const { low, high } of contactBands(walls, load))
    if (bottom > low + 1e-7 && bottom < high - 1e-7) return true;
  return false;
}

// Only the solver-to-document transition may remove contact compliance.
// Keep free flight intact and leave larger overlaps to the normal validator.
export function restartBottom(walls: readonly RoboticsRectObstacle[], load: Load, bottom: number) {
  const tolerance = 0.0005;
  let result = Math.max(0, bottom);
  for (const { low, high } of contactBands(walls, load)) {
    if (result <= low || result >= high) continue;
    const contact = result - low < high - result && low >= 0 ? low : high;
    if (Math.abs(contact - bottom) <= tolerance) result = contact;
  }
  return result;
}

// Align all wheel contact points to the plane through the axle without
// changing the heading on the XY map. Never synthesize a pose during motion.
export function roadFrame(
  walls: readonly RoboticsRectObstacle[],
  pose: RoboticsPose,
  halfZ: number,
) {
  const { height, normal: n } = roadSurface(walls, pose.xMeters, pose.yMeters);
  const a = pose.headingRadians;
  const c = Math.cos(a),
    s = Math.sin(a);
  const slope = n.z > 0.5;
  return {
    rotation: bodyRotation({
      headingRadians: a,
      tiltXRadians: slope ? Math.asin(Math.max(-1, Math.min(1, s * n.x - c * n.y))) : 0,
      tiltYRadians: slope ? Math.atan2(c * n.x + s * n.y, n.z) : 0,
    }),
    centerZMeters: height + halfZ / (slope ? n.z : 1),
  };
}
