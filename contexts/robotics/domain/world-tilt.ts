import type { RoboticsBody, RoboticsBall, RoboticsPoint } from './world-document.js';
import type { SpatialTransform } from './world-physics.js';

type Orientation = Pick<RoboticsBall, 'headingRadians' | 'tiltXRadians' | 'tiltYRadians'>;
type Projection = Pick<
  RoboticsBody,
  'headingRadians' | 'tiltXRadians' | 'tiltYRadians' | 'heightMeters'
> &
  (
    | { kind: 'box'; widthMeters: number; depthMeters: number }
    | { kind: 'can'; radiusMeters: number }
  );
type Axis = readonly [number, number, number];
type Rotation = SpatialTransform['rotation'];
const dot = (a: Axis, b: Axis) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Axis, b: Axis): Axis => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const x: Axis = [1, 0, 0],
  y: Axis = [0, 1, 0],
  z: Axis = [0, 0, 1];
const epsilon = 1e-8;
// A full revolution can leave a residual of a few machine epsilons.
export const cleanTilt = (angle: number) => (Math.abs(angle) < 1e-10 ? 0 : angle);
export const tilted = (body: Orientation) =>
  !!(cleanTilt(body.tiltXRadians ?? 0) || cleanTilt(body.tiltYRadians ?? 0));

// Local roll, then pitch, then the field heading. The solver, ray tests
// and drawing all receive this same quaternion in x,y,z,w order.
export function bodyRotation(body: Orientation, heading = body.headingRadians ?? 0): Rotation {
  const a = (body.tiltXRadians ?? 0) / 2,
    b = (body.tiltYRadians ?? 0) / 2,
    c = heading / 2;
  const ca = Math.cos(a),
    sa = Math.sin(a),
    cb = Math.cos(b),
    sb = Math.sin(b),
    cc = Math.cos(c),
    sc = Math.sin(c);
  return [
    sa * cb * cc - ca * sb * sc,
    ca * sb * cc + sa * cb * sc,
    ca * cb * sc - sa * sb * cc,
    ca * cb * cc + sa * sb * sc,
  ];
}
export function basis([a, b, c, w]: Rotation): [Axis, Axis, Axis] {
  return [
    [1 - 2 * (b * b + c * c), 2 * (a * b + c * w), 2 * (a * c - b * w)],
    [2 * (a * b - c * w), 1 - 2 * (a * a + c * c), 2 * (b * c + a * w)],
    [2 * (a * c + b * w), 2 * (b * c - a * w), 1 - 2 * (a * a + b * b)],
  ];
}
// Inverse of bodyRotation. At ±90° pitch the two other axes coincide.
// Keep their combined rotation in the heading, with zero roll.
export function rotationAngles(rotation: Rotation) {
  const [i, j, k] = basis(rotation);
  const horizontal = Math.hypot(i[0], i[1]);
  const singular = horizontal < 1e-10;
  return {
    headingRadians: singular ? Math.atan2(-j[0], j[1]) : Math.atan2(i[1], i[0]),
    tiltXRadians: singular ? 0 : cleanTilt(Math.atan2(j[2], k[2])),
    tiltYRadians: cleanTilt(Math.atan2(-i[2], horizontal)),
  };
}
export function bodyExtents(body: Projection, rotation = bodyRotation(body)) {
  const [i, j, k] = basis(rotation);
  const project = (axis: Axis) =>
    (Math.abs(dot(k, axis)) * body.heightMeters) / 2 +
    (body.kind === 'box'
      ? (Math.abs(dot(i, axis)) * body.widthMeters + Math.abs(dot(j, axis)) * body.depthMeters) / 2
      : Math.hypot(dot(i, axis), dot(j, axis)) * body.radiusMeters);
  return { x: project(x), y: project(y), z: project(z) };
}
export function bodyTransform(body: Projection, bottom: number): SpatialTransform {
  const rotation = bodyRotation(body);
  return {
    centerZMeters: bottom + bodyExtents(body, rotation).z,
    rotation,
    velocityZMetersPerSecond: 0,
    spin: [0, 0, 0],
  };
}

// Exact support function for a box and the 24-sided convex can used
// by Cannon. Opposite faces and parallel edges share a separating axis.
function solid(body: Projection) {
  const axes = basis(bodyRotation(body)),
    [i, j, k] = axes;
  if (body.kind === 'box')
    return {
      faces: axes,
      edges: axes,
      radius: (n: Axis) =>
        (Math.abs(dot(n, i)) * body.widthMeters +
          Math.abs(dot(n, j)) * body.depthMeters +
          Math.abs(dot(n, k)) * body.heightMeters) /
        2,
    };
  const rim = (index: number): Axis => {
    const angle = (index * Math.PI) / 12;
    const a = Math.cos(angle),
      b = Math.sin(angle);
    return [i[0] * a + j[0] * b, i[1] * a + j[1] * b, i[2] * a + j[2] * b];
  };
  const radial = Array.from({ length: 12 }, (_, n) => rim(n + 0.5));
  const vertices = radial.map((_, n) => rim(n));
  return {
    faces: [k, ...radial],
    edges: [k, ...radial.map((axis) => cross(axis, k))],
    radius: (n: Axis) => {
      let r = 0;
      for (const v of vertices) r = Math.max(r, Math.abs(dot(n, v)));
      return r * body.radiusMeters + (Math.abs(dot(n, k)) * body.heightMeters) / 2;
    },
  };
}
// The open interval of vertical centre offsets for which two shapes
// intersect at the given horizontal offset. Endpoints are legal contact.
function verticalBand(a: Projection, b: Projection, dx: number, dy: number) {
  const first = solid(a),
    second = solid(b);
  let low = -Infinity,
    high = Infinity;
  function clip(n: Axis) {
    const len = Math.hypot(...n);
    if (len < 1e-10) return true;
    const r = first.radius(n) + second.radius(n);
    const p = dx * n[0] + dy * n[1];
    if (Math.abs(n[2]) < len * 1e-10) return Math.abs(p) < r - epsilon * len;
    const start = (-r - p) / n[2],
      end = (r - p) / n[2];
    low = Math.max(low, Math.min(start, end));
    high = Math.min(high, Math.max(start, end));
    return high > low;
  }
  for (const n of [...first.faces, ...second.faces]) if (!clip(n)) return;
  for (const u of first.edges) for (const v of second.edges) if (!clip(cross(u, v))) return;
  return { low, high };
}
export function intersectsBody(
  a: Projection & RoboticsPoint,
  b: RoboticsBody | RoboticsBall,
  baseA: number,
  baseB: number,
) {
  const dx = b.xMeters - a.xMeters,
    dy = b.yMeters - a.yMeters;
  const extent = bodyExtents(a);
  const halfB =
    'kind' in b ? bodyExtents(b) : { x: b.radiusMeters, y: b.radiusMeters, z: b.radiusMeters };
  const dz = baseB + halfB.z - baseA - extent.z;
  if (
    Math.abs(dx) >= extent.x + halfB.x - epsilon ||
    Math.abs(dy) >= extent.y + halfB.y - epsilon ||
    Math.abs(dz) >= extent.z + halfB.z - epsilon
  )
    return false;
  if ('kind' in b) {
    const band = verticalBand(a, b, dx, dy);
    return !!band && dz > band.low + epsilon && dz < band.high - epsilon;
  }
  const [i, j, k] = basis(bodyRotation(a)),
    delta: Axis = [dx, dy, dz];
  const u = Math.abs(dot(i, delta)),
    v = Math.abs(dot(j, delta)),
    w = Math.max(0, Math.abs(dot(k, delta)) - a.heightMeters / 2);
  const radial =
    a.kind === 'box'
      ? Math.hypot(Math.max(0, u - a.widthMeters / 2), Math.max(0, v - a.depthMeters / 2))
      : Math.max(0, Math.hypot(u, v) - a.radiusMeters);
  return Math.hypot(radial, w) < b.radiusMeters - epsilon;
}
// Orthographic convex outline of the actual oriented solid on the field.
// Use the same 24 rim samples as the collision solid for a cylinder.
type XY = readonly [number, number];
const side = (a: XY, b: XY, p: XY) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

function footprint(body: RoboticsBody): XY[] {
  const [i, j, k] = basis(bodyRotation(body));
  const points: XY[] = [];
  for (const sign of [-1, 1]) {
    const z = (sign * body.heightMeters) / 2;
    const add = (u: number, v: number) =>
      points.push([
        body.xMeters + i[0] * u + j[0] * v + k[0] * z,
        body.yMeters + i[1] * u + j[1] * v + k[1] * z,
      ]);
    if (body.kind === 'box') {
      for (const x of [-1, 1])
        for (const y of [-1, 1]) add((x * body.widthMeters) / 2, (y * body.depthMeters) / 2);
    } else {
      for (let n = 0; n < 24; n++)
        add(
          body.radiusMeters * Math.cos((n * Math.PI) / 12),
          body.radiusMeters * Math.sin((n * Math.PI) / 12),
        );
    }
  }
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const chain = () => {
    const line: XY[] = [];
    for (const p of points) {
      while (line.length >= 2 && side(line.at(-2)!, line.at(-1)!, p) <= 1e-14) line.pop();
      line.push(p);
    }
    line.pop();
    return line;
  };
  const lower = chain();
  points.reverse();
  return lower.concat(chain());
}

function area(p: XY[]) {
  return p.slice(2).reduce((sum, c, index) => sum + side(p[0]!, p[index + 1]!, c), 0) / 2;
}

// v29 h80: ignore a glancing overlap. Clip actual footprints instead of
// testing axis-aligned bounds, which include empty space around a tilted box.
function catchesBox(lower: RoboticsBody, upper: RoboticsBody) {
  const a = footprint(lower),
    b = footprint(upper);
  let region = b;
  let u = a.at(-1)!;
  for (const v of a) {
    const clipped: XY[] = [];
    let first = region.at(-1)!;
    for (const last of region) {
      const l = side(u, v, first),
        r = side(u, v, last);
      if (l < 0 !== r < 0) {
        const f = l / (l - r);
        clipped.push([first[0] + f * (last[0] - first[0]), first[1] + f * (last[1] - first[1])]);
      }
      if (r >= 0) clipped.push(last);
      first = last;
    }
    if (clipped.length < 3) return false;
    region = clipped;
    u = v;
  }
  const span = (axis: 0 | 1) => {
    const coords = region.map((p) => p[axis]);
    return Math.max(...coords) - Math.min(...coords);
  };
  return (
    area(region) + 1e-12 >= Math.max(1e-6, 0.2 * Math.min(area(a), area(b))) &&
    Math.min(span(0), span(1)) >= 0.003 - 1e-10
  );
}

// Rounded items require a surface under their centre (v29 tS). The centre
// ray also supplies a known interior point for the sphere's vertical search.
export function dropBottom(
  support: RoboticsBody,
  base: number,
  load: RoboticsBody | RoboticsBall,
  centreSurface: number | null,
) {
  if ('kind' in load && load.kind === 'box') {
    if (!catchesBox(support, load)) return;
  } else if (centreSurface === null) return;
  return atOffset(support, base, load, load, centreSurface ?? base);
}

function atOffset(
  support: RoboticsBody,
  base: number,
  load: RoboticsBody | RoboticsBall,
  centre: RoboticsPoint,
  centreSurface: number,
) {
  const half = bodyExtents(support).z;
  if (!tilted(support) && (!('kind' in load) || !tilted(load))) return base + 2 * half;
  if ('kind' in load) {
    const band = verticalBand(
      support,
      load,
      centre.xMeters - support.xMeters,
      centre.yMeters - support.yMeters,
    );
    if (!band) return;
    return Math.max(0, base + half + band.high - bodyExtents(load).z);
  }
  // A sphere can first touch an edge, not necessarily the highest corner.
  const ball = { ...load, xMeters: centre.xMeters, yMeters: centre.yMeters };
  let lo = centreSurface - load.radiusMeters,
    hi = base + 2 * half;
  for (let i = 0; i < 42; i++) {
    const middle = (hi + lo) / 2;
    if (intersectsBody(support, ball, base, middle)) lo = middle;
    else hi = middle;
  }
  return Math.max(0, hi + epsilon);
}

export function supportBottom(
  support: RoboticsBody,
  base: number,
  load: RoboticsBody | RoboticsBall,
) {
  const half = bodyExtents(support).z;
  return atOffset(support, base, load, support, base + half) ?? base + 2 * half;
}

/** Resolve a resting part's upward face, including a box lying on either side. */
export function graspSurface(body: RoboticsBody, rotation = bodyRotation(body)) {
  const axes = basis(rotation);
  if (body.kind === 'can') {
    const up = axes[2][2];
    return {
      height: body.heightMeters,
      width: 2 * body.radiusMeters,
      depth: 2 * body.radiusMeters,
      flat: Math.abs(up) > 0.995,
      heading: 0,
    };
  }
  const size = [body.widthMeters, body.depthMeters, body.heightMeters];
  let top = 2;
  for (const axis of [0, 1]) if (Math.abs(axes[axis]![2]) > Math.abs(axes[top]![2])) top = axis;
  const first = (top + 1) % 3,
    second = (top + 2) % 3;
  const direction = axes[first]!;
  return {
    height: size[top]!,
    width: size[first]!,
    depth: size[second]!,
    flat: Math.abs(axes[top]![2]) > 0.995,
    heading: Math.atan2(direction[1], direction[0]),
  };
}
