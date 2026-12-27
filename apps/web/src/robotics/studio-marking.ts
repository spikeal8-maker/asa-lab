import {
  nextRoboticsObjectId,
  type RoboticsFieldDecoration,
  type RoboticsFloorMark,
  type RoboticsPoint,
  type RoboticsWorldDocument,
  type RoboticsObjectKey,
} from '@asa-lab/robotics/world-document';
import { translateRoboticsObject } from '@asa-lab/robotics/world-authoring';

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
      const copy = { ...mark, id, ...(groupId ? { groupId } : {}) };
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
