import { parseRoboticsWorldDocument, type RoboticsWorldDocument as World } from './world';

export type FieldChange = 'edit' | 'robot' | 'replace';

type Item = World['field']['balls'][number] | NonNullable<World['field']['bodies']>[number];
const position = ['xMeters', 'yMeters', 'baseHeightMeters'] as const;
const angles = ['headingRadians', 'tiltXRadians', 'tiltYRadians'] as const;

function authoredItems<T extends Item>(
  base: readonly T[],
  shown: readonly T[],
  next: readonly T[],
) {
  const starts = new Map(base.map((item) => [item.id, item]));
  const before = new Map(shown.map((item) => [item.id, item]));
  return next.map((item) => {
    const start = starts.get(item.id);
    const current = before.get(item.id);
    if (!start || !current) return item;
    // A material edit is not a placement. A direct drag, even along just
    // one axis, places the item at the complete position seen by the user.
    const authored = { ...item };
    for (const keys of [position, angles]) {
      if (keys.some((key) => item[key] !== current[key])) continue;
      for (const key of keys) {
        if (start[key] === undefined) Reflect.deleteProperty(authored, key);
        else Object.assign(authored, { [key]: start[key] });
      }
    }
    return authored;
  });
}

function sameStart(a: World, b: World) {
  return (
    a.initialPose.xMeters === b.initialPose.xMeters &&
    a.initialPose.yMeters === b.initialPose.yMeters &&
    a.initialPose.headingRadians === b.initialPose.headingRadians
  );
}

/** The live world can contain a whole chain of pushed loads, including
 * rolled balls. Only the authored layout is serialized. Both must be valid. */
export function resetLayout(base: World, shown: World, next: World, change: FieldChange): World {
  if (change === 'replace') return next;
  if (change === 'robot') {
    // v29 updates the start when the robot is dragged. Keep the last valid
    // start if it would otherwise be inside an object on reset.
    if (sameStart(base, next)) return base;
    const candidate = parseRoboticsWorldDocument({ ...base, initialPose: next.initialPose });
    return candidate.ok ? candidate.world : base;
  }
  if (shown === base) return next;
  const field = next.field;
  const parsed = parseRoboticsWorldDocument({
    ...next,
    initialPose: sameStart(next, shown) ? base.initialPose : next.initialPose,
    field: {
      ...field,
      balls: authoredItems(base.field.balls, shown.field.balls, field.balls),
      ...(field.bodies
        ? { bodies: authoredItems(base.field.bodies ?? [], shown.field.bodies ?? [], field.bodies) }
        : {}),
    },
  });
  if (!parsed.ok)
    throw new Error('В исходной расстановке это изменение невозможно. ' + parsed.message);
  return parsed.world;
}
