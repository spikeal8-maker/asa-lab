import * as THREE from 'three';
import {
  ROBOTICS_SCENE_LIMITS,
  nextRoboticsObjectId,
  strokeBatches,
  type RoboticsWorldDocument,
  type RoboticsObjectKey,
  type RoboticsFloorMark,
  terrainEcho,
  roadSurface,
  terrainParts,
  type RoboticsPoint,
  type RoboticsRectObstacle,
} from '@asa-lab/robotics/world-document';

type InkRun = { surfaceId: string | null; points: RoboticsPoint[] };
function mix(a: RoboticsPoint, b: RoboticsPoint, t: number) {
  if (t === 0) return a;
  if (t === 1) return b;
  return {
    xMeters: a.xMeters + (b.xMeters - a.xMeters) * t,
    yMeters: a.yMeters + (b.yMeters - a.yMeters) * t,
  };
}

// Project each convex road edge onto the drawing plane. A single pointer event
// can traverse an entire ramp even when both sampled ends lie on the floor.
export function inkRuns(walls: readonly RoboticsRectObstacle[], points: readonly RoboticsPoint[]) {
  const roads = walls.flatMap((wall) => terrainParts(wall).filter((p) => p.road));
  if (!roads.length) return points.length > 1 ? [{ surfaceId: null, points: [...points] }] : [];
  const runs: InkRun[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    const dx = b.xMeters - a.xMeters,
      dy = b.yMeters - a.yMeters;
    const length = Math.hypot(dx, dy);
    if (length < 1e-10) continue;
    const cuts = [0, 1];
    for (const part of roads) {
      for (const [v, w] of part.edges) {
        const vx = w.x - v.x,
          vy = w.y - v.y;
        const cross = dx * vy - dy * vx;
        if (Math.abs(cross) < 1e-14) continue;
        const px = v.x - a.xMeters,
          py = v.y - a.yMeters;
        const t = (px * vy - py * vx) / cross,
          u = (px * dy - py * dx) / cross;
        if (t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9) cuts.push(t);
      }
    }
    cuts.sort((x, y) => x - y);
    let at = 0;
    for (const end of cuts) {
      if ((end - at) * length < 1e-9) continue;
      const sample = mix(a, b, (at + end) / 2);
      const id = roadSurface(walls, sample.xMeters, sample.yMeters, Infinity).surfaceId;
      const prev = runs.at(-1),
        last = mix(a, b, end);
      if (prev && prev.surfaceId === id) {
        if (at === 0) prev.points.push(last);
        else prev.points[prev.points.length - 1] = last;
      } else runs.push({ surfaceId: id, points: [mix(a, b, at), last] });
      at = end;
    }
  }
  return runs;
}

export function inkCurve(a: RoboticsPoint, c: RoboticsPoint, b: RoboticsPoint) {
  return Array.from({ length: 33 }, (_, index) => {
    const t = index / 32;
    return mix(mix(a, c, t), mix(c, b, t), t);
  });
}

// A group has exactly one support and a pivot inside that support. All runs
// are written in one document change so undo never leaves a half-drawn path.
export function appendInk(
  world: RoboticsWorldDocument,
  runs: readonly InkRun[],
  widthMeters: number,
  color: string,
  bind = true,
  original?: RoboticsFloorMark,
) {
  let next = world;
  let key: RoboticsObjectKey | undefined;
  for (const { surfaceId, points } of runs) {
    // The document requires 1 mm per grouped segment. Merge near-duplicate
    // samples into the end of the run without moving the seam itself.
    const clean = [points[0]!];
    const gap = (a: RoboticsPoint, b: RoboticsPoint) =>
      Math.hypot(a.xMeters - b.xMeters, a.yMeters - b.yMeters);
    for (const p of points.slice(1, -1)) if (gap(clean.at(-1)!, p) >= 0.001) clean.push(p);
    const last = points.at(-1)!;
    while (clean.length > 1 && gap(clean.at(-1)!, last) < 0.001) clean.pop();
    if (gap(clean.at(-1)!, last) < 0.001) continue;
    clean.push(last);
    const groupId =
      (!key && original?.groupId) ||
      (clean.length > 2 || gap(clean[0]!, last) < 0.02
        ? nextRoboticsObjectId(next, 'line-group')
        : undefined);
    const groupPivot = runs.length > 1 ? mix(clean[0]!, clean[1]!, 0.5) : clean[0]!;
    if (next.field.floorMarks.length + clean.length - 1 > ROBOTICS_SCENE_LIMITS.floorMarks)
      return null;
    for (let i = 1; i < clean.length; i++) {
      const id = !key && original ? original.id : nextRoboticsObjectId(next, 'line');
      key ??= groupId ? `mark-group:${groupId}` : `mark:${id}`;
      const mark: RoboticsFloorMark = {
        id,
        kind: 'line',
        label: original?.label ?? 'Линия',
        ...(original?.editLocked ? { editLocked: true } : {}),
        start: clean[i - 1]!,
        end: clean[i]!,
        widthMeters,
        color,
        ...(bind ? { surfaceId } : {}),
        ...(groupId ? { groupId, groupPivot } : {}),
      };
      next = { ...next, field: { ...next.field, floorMarks: [...next.field.floorMarks, mark] } };
    }
  }
  return { world: next, key };
}

// Re-cut the selected, continuous stroke only when its coordinates changed.
// Changing a support itself must keep its paint, including paint under bridges.
export function refitMovedInk(
  previous: RoboticsWorldDocument,
  next: RoboticsWorldDocument,
  selection: RoboticsObjectKey | null,
) {
  if (
    !selection?.startsWith('mark') ||
    previous.field.floorMarks === next.field.floorMarks ||
    !next.field.obstacles.length
  )
    return next;
  const marks = next.field.floorMarks;
  const index = marks.findIndex(
    (m) => selection === 'mark:' + m.id || (!!m.groupId && selection === 'mark-group:' + m.groupId),
  );
  const first = marks[index];
  if (
    !first ||
    first.kind === 'area' ||
    first.surfaceId === undefined ||
    first.tileWidthMeters ||
    first.backingMeters ||
    first.label === 'Плитка трассы'
  )
    return next;
  const count = first.groupId ? marks.filter((m) => m.groupId === first.groupId).length : 1;
  const batch = strokeBatches(marks.slice(index, index + count)).next().value;
  if (!batch || batch.tail.length + 1 !== count) return next;
  const changed = marks.slice(index, index + count).some((m, i) => {
    const source = previous.field.floorMarks[index + i];
    if (!source || m.id !== source.id || source.kind === 'area' || m.kind === 'area') return false;
    const different = (a: RoboticsPoint, b: RoboticsPoint) =>
      a.xMeters !== b.xMeters || a.yMeters !== b.yMeters;
    return (
      different(source.start, m.start) ||
      different(source.end, m.end) ||
      (m.kind === 'curve' && source.kind === 'curve' && different(source.control, m.control))
    );
  });
  if (!changed) return next;
  const path =
    first.kind === 'curve'
      ? inkCurve(first.start, first.control, first.end)
      : [first.start, first.end, ...batch.tail];
  const runs = inkRuns(next.field.obstacles, path);
  if (!runs.length) return next;
  let replacement: RoboticsFloorMark[];
  if (runs.length === 1) {
    const surfaceId = runs[0]!.surfaceId;
    replacement = marks.slice(index, index + count).map((mark) => ({ ...mark, surfaceId }));
  } else {
    // Keep the original selection and order for undo, hit tests and sensor priority.
    const rest = [...marks.slice(0, index), ...marks.slice(index + count)];
    const result = appendInk(
      { ...next, field: { ...next.field, floorMarks: rest } },
      runs,
      first.widthMeters,
      first.color,
      true,
      first,
    );
    if (!result || !result.key) return null;
    replacement = result.world.field.floorMarks.slice(rest.length);
  }
  return {
    ...next,
    field: {
      ...next.field,
      floorMarks: [...marks.slice(0, index), ...replacement, ...marks.slice(index + count)],
    },
  };
}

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
  // Intersect each top face with the painted footprint in XY. Interpolating
  // the face vertices in 3D preserves both sloping edges and the exact crest.
  // Never drop a full strip because just one of its two corners left the road.
  function paintFace(outline: THREE.Vector2[]) {
    for (const wall of roads)
      for (const part of terrainParts(wall)) {
        if (!part.road) continue;
        for (const face of part.faces) {
          if (face.n.z < 1e-8) continue;
          let polygon = face.indices.map((id) => part.vertices[id]!);
          for (let i = 0; i < outline.length && polygon.length >= 3; i++) {
            const a = outline[i]!,
              b = outline[(i + 1) % outline.length]!;
            const side = (p: { x: number; y: number }) =>
              (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
            const clipped: typeof polygon = [];
            let from = polygon.at(-1)!;
            let prev = side(from);
            for (const to of polygon) {
              const next = side(to);
              if ((prev < 0 && next > 0) || (prev > 0 && next < 0)) {
                const t = prev / (prev - next);
                clipped.push({
                  x: from.x + t * (to.x - from.x),
                  y: from.y + t * (to.y - from.y),
                  z: from.z + t * (to.z - from.z),
                });
              }
              if (next >= 0) clipped.push(to);
              from = to;
              prev = next;
            }
            polygon = clipped;
          }
          if (polygon.length < 3) continue;
          const first = positions.length / 3;
          for (const p of polygon) positions.push(p.x, p.y, ground + p.z);
          for (let i = 2; i < polygon.length; i++) triangles.push(first, first + i - 1, first + i);
        }
      }
  }
  function vertex(x: number, y: number) {
    const hit = roads.length ? roadSurface(roads, x, y, Infinity) : null;
    positions.push(x, y, ground + (hit?.height ?? 0));
    return positions.length / 3 - 1;
  }
  function arc(p: THREE.Vector2, start: number, angle: number) {
    const count = Math.ceil((12 * angle) / Math.PI);
    if (!count) return;
    if (clipToSurface) {
      const sector = [p];
      for (let i = 0; i <= count; i++) {
        const t = start + (angle * i) / count;
        sector.push(new THREE.Vector2(p.x + Math.cos(t) * radius, p.y + Math.sin(t) * radius));
      }
      paintFace(sector);
      return;
    }
    const center = vertex(p.x, p.y);
    for (let i = 0; i <= count; i++) {
      const t = start + (angle * i) / count;
      const end = vertex(p.x + Math.cos(t) * radius, p.y + Math.sin(t) * radius);
      if (i) triangles.push(center, end - 1, end);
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
    if (clipToSurface) {
      paintFace([
        new THREE.Vector2(a.x + nx, a.y + ny),
        new THREE.Vector2(a.x - nx, a.y - ny),
        new THREE.Vector2(b.x - nx, b.y - ny),
        new THREE.Vector2(b.x + nx, b.y + ny),
      ]);
    } else {
      // Unbound legacy marks may cross several surfaces. Keep their sampling rule.
      const steps = roads.length ? Math.ceil(distance / 0.01) : 1;
      for (let j = 0; j <= steps; j++) {
        const x = a.x + dx * (j / steps),
          y = a.y + dy * (j / steps);
        const top = vertex(x + nx, y + ny);
        vertex(x - nx, y - ny);
        if (j) triangles.push(top - 2, top - 1, top, top - 1, top + 1, top);
      }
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
