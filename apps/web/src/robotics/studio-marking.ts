import {
  nextRoboticsObjectId,
  type RoboticsFieldDecoration,
  type RoboticsFloorMark,
  type RoboticsPoint,
  type RoboticsWorldDocument,
  type RoboticsObjectKey,
} from '@asa-lab/robotics/world-document';
import { copyRoboticsFloorMark, translateRoboticsObject } from '@asa-lab/robotics/world-authoring';

export type FieldMarking =
  | { type: 'paint'; marks: RoboticsFloorMark[] }
  | { type: 'visual'; visual: RoboticsFieldDecoration };
export function fieldMarking(
  world: RoboticsWorldDocument,
  key: RoboticsObjectKey | null,
): FieldMarking | undefined {
  if (key?.startsWith('decoration:')) {
    const visual = world.field.visuals?.find((item) => key === 'decoration:' + item.id);
    return visual && visual.kind !== 'image' ? { type: 'visual', visual } : undefined;
  }
  if (!key?.startsWith('mark')) return;
  const marks = world.field.floorMarks.filter(
    (m) => (m.groupId ? 'mark-group:' + m.groupId : 'mark:' + m.id) === key,
  );
  if (!marks.length || marks.some((m) => m.kind === 'area' && m.zone)) return;
  return { type: 'paint', marks };
}

export function editMarking(world: RoboticsWorldDocument, marking: FieldMarking) {
  const field = world.field;
  if (marking.type === 'visual') {
    const visual = marking.visual;
    return {
      ...world,
      field: { ...field, visuals: field.visuals!.map((v) => (v.id === visual.id ? visual : v)) },
    };
  }
  const byId = new Map(marking.marks.map((m) => [m.id, m]));
  return {
    ...world,
    field: { ...field, floorMarks: field.floorMarks.map((m) => byId.get(m.id) ?? m) },
  };
}

// The clipboard retains the geometry at copy time, independent of future
// edits and deletion. Allocate fresh segment IDs and one shared pivot.
export function pasteMarking(world: RoboticsWorldDocument, marking: FieldMarking) {
  const field = world.field;
  let key: RoboticsObjectKey,
    step = 0.1;
  let draft = world;
  if (marking.type === 'visual') {
    const id = nextRoboticsObjectId(world, 'visual');
    draft = {
      ...world,
      field: { ...field, visuals: [...(field.visuals ?? []), { ...marking.visual, id }] },
    };
    key = ('decoration:' + id) as RoboticsObjectKey;
  } else {
    const groupId = marking.marks[0]!.groupId ? nextRoboticsObjectId(world, 'mark-group') : null;
    let first = '';
    for (const mark of marking.marks) {
      const id = nextRoboticsObjectId(draft, 'mark');
      if (!first) first = id;
      const copy = copyRoboticsFloorMark(draft, mark, id, groupId ?? undefined);
      draft = {
        ...draft,
        field: { ...draft.field, floorMarks: [...draft.field.floorMarks, copy] },
      };
    }
    key = groupId ? `mark-group:${groupId}` : `mark:${first}`;
    if (groupId) step = field.tiles?.sizeMeters ?? 0.3;
  }
  let error: unknown;
  for (const distance of [step, 0.02])
    for (const [x, y] of [
      [1, 1],
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
      [-1, -1],
      [1, -1],
      [-1, 1],
    ] as const) {
      try {
        return { world: translateRoboticsObject(draft, key, x * distance, y * distance), key };
      } catch (e) {
        error = e;
      }
    }
  throw error;
}

// Keep corners and sample long straight sections at the same intervals as Studio v29.
export function simplifyFieldStroke(samples: readonly RoboticsPoint[]) {
  if (samples.length < 3) return [...samples];
  const points = [samples[0]!];
  for (let i = 1; i < samples.length - 1; i++) {
    const a = points.at(-1)!,
      b = samples[i]!,
      c = samples[i + 1]!;
    const dx = c.xMeters - a.xMeters,
      dy = c.yMeters - a.yMeters;
    const chord = Math.hypot(dx, dy),
      step = Math.hypot(b.xMeters - a.xMeters, b.yMeters - a.yMeters);
    const error = chord
      ? Math.abs(dx * (a.yMeters - b.yMeters) - dy * (a.xMeters - b.xMeters)) / chord
      : step;
    if (error > 0.004 || step > 0.08) points.push(b);
  }
  const last = samples.at(-1)!,
    tail = points.at(-1)!;
  if (Math.hypot(last.xMeters - tail.xMeters, last.yMeters - tail.yMeters) >= 0.001)
    points.push(last);
  return points;
}

// Keep the line, Bezier control, centre and dark backing in one local frame.
// A resize after a 90° turn must still act along the original tile axes.
export function transformTile(
  marks: readonly RoboticsFloorMark[],
  fallback: number,
  changes: {
    center?: RoboticsPoint;
    width?: number;
    depth?: number;
    heading?: number;
    inverse?: boolean;
  },
) {
  const first = marks[0],
    pivot = first?.groupPivot;
  if (!pivot || !first) return [...marks];
  const center = changes.center ?? pivot;
  const w = first.tileWidthMeters ?? first.backingMeters ?? fallback,
    d = first.tileDepthMeters ?? first.backingMeters ?? fallback;
  const width = changes.width ?? w,
    depth = changes.depth ?? d;
  const before = first.tileHeadingRadians ?? 0,
    after = changes.heading ?? before;
  const inverse = changes.inverse ?? marks.some((m) => !!m.backingMeters);
  const local = (point: RoboticsPoint) => {
    const dx = point.xMeters - pivot.xMeters,
      dy = point.yMeters - pivot.yMeters;
    const x = ((dx * Math.cos(before) + dy * Math.sin(before)) * width) / w;
    const y = ((dy * Math.cos(before) - dx * Math.sin(before)) * depth) / d;
    return {
      xMeters: center.xMeters + x * Math.cos(after) - y * Math.sin(after),
      yMeters: center.yMeters + y * Math.cos(after) + x * Math.sin(after),
    };
  };
  return marks.map((m, i): RoboticsFloorMark => {
    if (m.kind === 'area') return m;
    const next = {
      ...m,
      groupPivot: center,
      tileHeadingRadians: Math.atan2(Math.sin(after), Math.cos(after)),
      tileWidthMeters: width,
      tileDepthMeters: depth,
      start: local(m.start),
      end: local(m.end),
      ...(m.kind === 'curve' ? { control: local(m.control) } : {}),
      color: changes.inverse === undefined ? m.color : inverse ? '#ffffff' : '#1e293b',
    };
    if (inverse && i === 0) next.backingMeters = width;
    else delete next.backingMeters;
    return next;
  });
}

export function positionStamp(
  marks: readonly RoboticsFloorMark[],
  center: RoboticsPoint,
  fallback: number,
) {
  const first = marks[0]!;
  if (first.kind === 'area')
    return [
      {
        ...first,
        xMeters: center.xMeters - first.widthMeters / 2,
        yMeters: center.yMeters - first.heightMeters / 2,
      },
    ];
  return transformTile(marks, fallback, { center });
}
