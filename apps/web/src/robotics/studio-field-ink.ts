import * as THREE from 'three';
import {
  terrainEcho,
  roadSurface,
  terrainParts,
  type RoboticsPoint,
  type RoboticsRectObstacle,
} from '@asa-lab/robotics/world-document';

export type FieldInkGesture = {
  radius?: number;
  mode: 'line' | 'curve' | 'free';
  preview: (samples: readonly RoboticsPoint[]) => void;
  finish: (samples: readonly RoboticsPoint[], moved: boolean) => void;
  cancel: () => void;
};

export function inkPoint(
  field: { widthMeters: number; heightMeters: number; table?: string; border?: boolean },
  p: RoboticsPoint | null,
  clamp: boolean,
  radius = 0,
): RoboticsPoint | null {
  if (!p || !Number.isFinite(p.xMeters) || !Number.isFinite(p.yMeters)) return null;
  // Validate contact at the centre, then fit the entire painted disc on the surface.
  const { widthMeters: w, heightMeters: h } = field;
  if (field.table === 'circle' && w === h && field.border !== false) {
    const r = w / 2,
      dx = p.xMeters - r,
      dy = p.yMeters - r,
      d = Math.hypot(dx, dy);
    if (!clamp && d > r) return null;
    if (d > r - radius && d > 0) {
      const k = Math.max(0, r - radius) / d;
      return { xMeters: r + dx * k, yMeters: r + dy * k };
    }
    return p;
  }
  if (!clamp && (p.xMeters < 0 || p.yMeters < 0 || p.xMeters > w || p.yMeters > h)) return null;
  return {
    xMeters: Math.max(radius, Math.min(w - radius, p.xMeters)),
    yMeters: Math.max(radius, Math.min(h - radius, p.yMeters)),
  };
}

// Preserve the last bends of long strokes as well as the first ones. Pointer
// events can cover many stylus samples, particularly while rendering in software.
export function sampleFieldInk(
  samples: RoboticsPoint[],
  event: PointerEvent,
  project: (x: number, y: number) => RoboticsPoint | null,
) {
  function take(e: PointerEvent) {
    const point = project(e.clientX, e.clientY);
    const last = samples.at(-1);
    if (
      !point ||
      (last && Math.hypot(last.xMeters - point.xMeters, last.yMeters - point.yMeters) <= 0.008)
    )
      return;
    if (samples.length >= 1200) {
      for (let i = 1; i < 600; i++) samples[i] = samples[2 * i]!;
      samples.length = 600;
    }
    samples.push(point);
  }
  event.getCoalescedEvents?.().forEach(take);
  take(event);
}

export function inkRayDistance(
  ray: THREE.Ray,
  walls: readonly RoboticsRectObstacle[],
  floor: number,
) {
  let nearest = floor;
  const direction = {
    x: ray.origin.x,
    y: ray.origin.y,
    z: ray.origin.z,
    dx: ray.direction.x,
    dy: ray.direction.y,
    dz: ray.direction.z,
  };
  for (const wall of walls)
    for (const part of terrainParts(wall))
      if (part.road) nearest = terrainEcho(part, direction, nearest);
  return nearest;
}

// The optical sensor uses distance to a finite segment. Round ends give that
// same footprint on screen, even for separately saved legs meeting at a bend.
export function fieldInkGeometry(
  points: readonly THREE.Vector2[],
  width: number,
  ground: number,
  walls: readonly RoboticsRectObstacle[] = [],
  { round = true, clipToSurface = false }: { round?: boolean; clipToSurface?: boolean } = {},
): THREE.BufferGeometry {
  const roads = walls.filter((wall) => terrainParts(wall).some((part) => part.road));
  const positions: number[] = [];
  const triangles: number[] = [];
  const radius = width / 2;
  function vertex(x: number, y: number) {
    const hit = roads.length ? roadSurface(roads, x, y, Infinity) : null;
    // Do not drape the edge of an elevated stripe down to the floor.
    if (clipToSurface && !hit?.surfaceId) return -1;
    positions.push(x, y, ground + (hit?.height ?? 0));
    return positions.length / 3 - 1;
  }
  function arc(p: THREE.Vector2, start: number, angle: number) {
    const count = Math.ceil((12 * angle) / Math.PI);
    if (!count) return;
    const center = vertex(p.x, p.y);
    if (center < 0) return;
    let last = -1;
    for (let i = 0; i <= count; i++) {
      const t = start + (angle * i) / count;
      const end = vertex(p.x + Math.cos(t) * radius, p.y + Math.sin(t) * radius);
      if (last >= 0 && end >= 0) triangles.push(center, last, end);
      last = end;
    }
  }
  let previous: number | undefined;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 1e-9) continue;
    const nx = (-dy * radius) / distance,
      ny = (dx * radius) / distance;
    // Intermediate samples follow slope changes on a ramp. Flat floor needs only two pairs.
    const steps = roads.length ? Math.ceil(distance / 0.01) : 1;
    let previousPair = -1;
    for (let j = 0; j <= steps; j++) {
      const x = a.x + dx * (j / steps),
        y = a.y + dy * (j / steps);
      const top = vertex(x + nx, y + ny);
      const bottom = vertex(x - nx, y - ny);
      const valid = top >= 0 && bottom >= 0;
      if (j && previousPair >= 0 && valid)
        triangles.push(previousPair, previousPair + 1, top, previousPair + 1, bottom, top);
      previousPair = valid ? top : -1;
    }
    const angle = Math.atan2(dy, dx);
    if (previous === undefined) {
      if (round) arc(a, angle + Math.PI / 2, Math.PI);
    } else {
      const delta = angle - previous;
      const turn = Math.atan2(Math.sin(delta), Math.cos(delta));
      if (Math.abs(turn) > 1e-6)
        arc(a, turn > 0 ? previous - Math.PI / 2 : angle + Math.PI / 2, Math.abs(turn));
    }
    previous = angle;
  }
  if (round && previous !== undefined) arc(points.at(-1)!, previous - Math.PI / 2, Math.PI);
  return new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    .setIndex(triangles);
}
