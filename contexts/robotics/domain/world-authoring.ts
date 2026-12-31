/** Pure source operations. One gesture/stamp is one validated document replacement. */
import {
  isRoboticsWorldV3,
  nextRoboticsObjectId,
  surfaceAtPoint,
  ROBOTICS_TILE_LIMITS,
  type RoboticsFloorMark,
  type RoboticsWorldV3Document,
  type RoboticsBall,
  type RoboticsBody,
  type RoboticsObjectKey,
  type RoboticsPoint,
  type RoboticsRectObstacle,
  type RoboticsWorldDocument,
} from './world-document.js';
import { parseRoboticsWorldDocument } from './world.js';
import { spatialBottom, spatialEcho } from './world-physics.js';
import { terrainBottom } from './world-terrain.js';
import { bodyExtents, dropBottom, intersectsBody } from './world-tilt.js';
export { sweepEditorRobot } from './world-editor-push.js';

type TrackTile = 'straight' | 'turn' | 'cross' | 't-junction' | 'diagonal' | 'edge-corner';
export type RoboticsTileStampKind =
  TrackTile | `${TrackTile}-inverse` | 'zone-start' | 'zone-checkpoint' | 'zone-finish';
const angle = (value: number): number => Math.atan2(Math.sin(value), Math.cos(value));
// Canonical generated geometry, far below physical precision; never expands parser bounds.
const metres = (value: number): number => Math.round(value * 1e12) / 1e12;
const moved = (point: RoboticsPoint, dx: number, dy: number): RoboticsPoint => ({
  xMeters: metres(point.xMeters + dx),
  yMeters: metres(point.yMeters + dy),
});
const rotated = (point: RoboticsPoint, pivot: RoboticsPoint, radians: number): RoboticsPoint => {
  const x = point.xMeters - pivot.xMeters,
    y = point.yMeters - pivot.yMeters;
  return {
    xMeters: metres(pivot.xMeters + x * Math.cos(radians) - y * Math.sin(radians)),
    yMeters: metres(pivot.yMeters + x * Math.sin(radians) + y * Math.cos(radians)),
  };
};
function checked(
  world: RoboticsWorldDocument,
  previous?: RoboticsWorldDocument,
): RoboticsWorldDocument {
  const result = parseRoboticsWorldDocument(previous ? followSurfaceMarks(previous, world) : world);
  if (!result.ok) throw new Error(result.message);
  return result.world;
}
export function canonicalRoboticsObjectKey(
  world: RoboticsWorldDocument,
  key: RoboticsObjectKey,
): RoboticsObjectKey {
  if (key.startsWith('mark:')) {
    const mark = world.field.floorMarks.find((candidate) => candidate.id === key.slice(5));
    if (mark?.groupId) return `mark-group:${mark.groupId}`;
  }
  return key;
}
function markMatches(mark: RoboticsFloorMark, key: RoboticsObjectKey): boolean {
  return key === `mark:${mark.id}` || (!!mark.groupId && key === `mark-group:${mark.groupId}`);
}
// A hit on any stroke of a tile addresses the whole tile, including imported
// groups where only one stroke carries the editor lock. "fixed" is a separate
// simulation setting and must not prevent the author from editing a prop.
export function isRoboticsObjectLocked(
  world: RoboticsWorldDocument,
  input: RoboticsObjectKey | null,
): boolean {
  if (!input) return false;
  const key = canonicalRoboticsObjectKey(world, input);
  const field = world.field;
  if (key === 'robot') return !!field.robotEditLocked;
  if (key.startsWith('mark'))
    return field.floorMarks.some((m) => m.editLocked && markMatches(m, key));
  if (key.startsWith('wall:'))
    return field.obstacles.some((w) => w.editLocked && key === 'wall:' + w.id);
  if (key.startsWith('ball:'))
    return field.balls.some((b) => b.editLocked && key === 'ball:' + b.id);
  return field.bodies?.some((b) => b.editLocked && key === 'body:' + b.id) ?? false;
}
function assertKey(world: RoboticsWorldDocument, input: RoboticsObjectKey): RoboticsObjectKey {
  const key = canonicalRoboticsObjectKey(world, input);
  if (
    key === 'robot' ||
    world.field.obstacles.some((item) => key === `wall:${item.id}`) ||
    world.field.balls.some((item) => key === `ball:${item.id}`) ||
    world.field.bodies?.some((item) => key === `body:${item.id}`) ||
    world.field.visuals?.some((item) => key === `decoration:${item.id}`) ||
    world.field.floorMarks.some((item) => markMatches(item, key))
  )
    return key;
  throw new Error('Предмет больше не существует на поле.');
}
function transformMark(
  mark: RoboticsFloorMark,
  transform: (point: RoboticsPoint) => RoboticsPoint,
): RoboticsFloorMark {
  const group = mark.groupPivot ? { groupPivot: transform(mark.groupPivot) } : {};
  if (mark.kind === 'area') return { ...mark, ...transform(mark), ...group };
  return {
    ...mark,
    start: transform(mark.start),
    end: transform(mark.end),
    ...group,
    ...(mark.kind === 'curve' ? { control: transform(mark.control) } : {}),
  };
}
function roadCentre(wall: RoboticsRectObstacle) {
  return moved(wall, wall.widthMeters / 2, wall.heightMeters / 2);
}

/** Keep paint in the local XY frame of its road. The renderer projects it onto the slope. */
export function followSurfaceMarks(
  previous: RoboticsWorldDocument,
  next: RoboticsWorldDocument,
): RoboticsWorldDocument {
  if (!next.field.floorMarks.some((mark) => mark.surfaceId)) return next;
  const before = new Map(previous.field.obstacles.map((wall) => [wall.id, wall]));
  const after = new Map(next.field.obstacles.map((wall) => [wall.id, wall]));
  let changed = false;
  const floorMarks = next.field.floorMarks.map((mark) => {
    if (!mark.surfaceId) return mark;
    const source = before.get(mark.surfaceId);
    const target = after.get(mark.surfaceId);
    if (!source || !target || source === target) return mark;
    const pivot = roadCentre(source);
    const centre = roadCentre(target);
    const dx = centre.xMeters - pivot.xMeters;
    const dy = centre.yMeters - pivot.yMeters;
    const turn = (target.headingRadians ?? 0) - (source.headingRadians ?? 0);
    if (!dx && !dy && !turn) return mark;
    changed = true;
    return transformMark(mark, (point) => moved(rotated(point, pivot, turn), dx, dy));
  });
  return changed ? { ...next, field: { ...next.field, floorMarks } } : next;
}

function translateStroke(
  walls: readonly RoboticsRectObstacle[],
  source: RoboticsFloorMark,
  transform: (point: RoboticsPoint) => RoboticsPoint,
) {
  const mark = transformMark(source, transform);
  if (mark.surfaceId === undefined || mark.kind === 'area') return mark;
  const pivot = mark.groupPivot ?? {
    xMeters: (mark.start.xMeters + mark.end.xMeters) / 2,
    yMeters: (mark.start.yMeters + mark.end.yMeters) / 2,
  };
  return { ...mark, surfaceId: surfaceAtPoint(walls, pivot) };
}

type Prop = RoboticsBody | RoboticsBall;
const extentOf = (item: Prop) =>
  'kind' in item
    ? bodyExtents(item)
    : { x: item.radiusMeters, y: item.radiusMeters, z: item.radiusMeters };
function overlapsXY(a: RoboticsBody, b: Prop) {
  const u = bodyExtents(a),
    v = extentOf(b);
  return Math.abs(a.xMeters - b.xMeters) < u.x + v.x && Math.abs(a.yMeters - b.yMeters) < u.y + v.y;
}

// SVG paints balls before boxes. A stacked load must still be pickable from
// above regardless of the order in which the user inserted these objects.
export function topFieldProp(
  world: RoboticsWorldDocument,
  point: RoboticsPoint,
  input: RoboticsObjectKey,
) {
  if (
    world.physicsProfile !== 'rigid-body-3d-v1' ||
    (!input.startsWith('body:') && !input.startsWith('ball:'))
  )
    return input;
  let key = input;
  let highest = -Infinity;
  for (const item of [...world.field.balls, ...(world.field.bodies ?? [])]) {
    const extent = extentOf(item);
    if (
      Math.abs(point.xMeters - item.xMeters) > extent.x ||
      Math.abs(point.yMeters - item.yMeters) > extent.y
    )
      continue;
    const from = spatialBottom(world, item) + 2 * extent.z + 0.001;
    const hit = spatialEcho(world, point, 0, 0, from, item, item, undefined, -1);
    if (hit === null || from - hit <= highest) continue;
    highest = from - hit;
    key = (('kind' in item ? 'body:' : 'ball:') + item.id) as RoboticsObjectKey;
  }
  return key;
}

// A downwards probe tests the same contacts as the document validator.
// If two pillars support one beam, pulling either one does not pick it up.
function restingOn(world: RoboticsWorldDocument, item: Prop) {
  if (!item.baseHeightMeters) return [];
  const z = item.baseHeightMeters;
  return (world.field.bodies ?? []).filter(
    (support) =>
      support !== item &&
      overlapsXY(support, item) &&
      intersectsBody(support, item, spatialBottom(world, support), z - 1e-6),
  );
}

const carried = new WeakMap<Prop, { world: RoboticsWorldDocument; items: Set<Prop> }>();
function stackFor(world: RoboticsWorldDocument, root: Prop) {
  const cached = carried.get(root);
  if (cached?.world === world) return cached.items;
  const items = new Set([root]);
  if ('kind' in root) {
    const props = [...(world.field.bodies ?? []), ...world.field.balls];
    const contacts = new Map<Prop, RoboticsBody[]>();
    for (const support of items) {
      if (!('kind' in support)) continue;
      for (const item of props) {
        if (items.has(item) || !item.baseHeightMeters || !overlapsXY(support, item)) continue;
        const under = contacts.get(item) ?? restingOn(world, item);
        contacts.set(item, under);
        if (
          !under.length ||
          !under.every((s) => items.has(s)) ||
          item.baseHeightMeters <= terrainBottom(world.field.obstacles, item) + 1e-7
        )
          continue;
        if (item.editLocked)
          throw Error('Разблокируйте верхний предмет, чтобы переместить стопку.');
        items.add(item);
      }
    }
  }
  carried.set(root, { world, items });
  return items;
}

// Explicit heights are also used for falling objects. Keep a freely suspended
// object at its chosen height. A resting load follows its new support instead.
export function landOnField<T extends Prop>(
  world: RoboticsWorldDocument,
  item: T,
  original?: T,
  moving?: ReadonlySet<Prop>,
): T {
  if (world.physicsProfile !== 'rigid-body-3d-v1') return item;
  if (
    item.baseHeightMeters !== undefined &&
    (!original ||
      (item.baseHeightMeters > terrainBottom(world.field.obstacles, original) + 1e-7 &&
        !restingOn(world, original).length))
  )
    return item;
  const ground = terrainBottom(world.field.obstacles, item);
  let z = ground;
  const levels: { support: RoboticsBody; base: number; top: number }[] = [];
  for (const support of world.field.bodies ?? []) {
    if (moving?.has(support) || support === original || !overlapsXY(support, item)) continue;
    const base = spatialBottom(world, support);
    const from = base + 2 * bodyExtents(support).z + 0.001;
    const distance =
      'kind' in item && item.kind === 'box'
        ? null
        : spatialEcho(world, item, 0, 0, from, support, support, undefined, -1);
    const top = dropBottom(support, base, item, distance === null ? null : from - distance);
    if (top !== undefined && top > ground) levels.push({ support, base, top });
  }
  // A sloping beam's lowest corner can touch the floor far from the load.
  // Test actual clearance after each rise. Sorting by the upper contact
  // endpoint means no later rise can intersect a level already processed.
  for (const { support, base, top } of levels.sort((a, b) => a.top - b.top)) {
    if (top > z && intersectsBody(support, item, base, z)) z = top;
  }
  if (z > ground + 1e-8) return { ...item, baseHeightMeters: z };
  // An absent base tracks the terrain, including subsequent slope edits.
  const { baseHeightMeters, ...placed } = item;
  return baseHeightMeters === undefined ? item : (placed as T);
}

function dragLoad(world: RoboticsWorldV3Document, root: Prop, dx: number, dy: number) {
  if (root.editLocked || (!dx && !dy)) return world;
  const moving = stackFor(world, root);
  const target = landOnField(world, { ...root, ...moved(root, dx, dy) }, root, moving);
  const dz = spatialBottom(world, target) - spatialBottom(world, root);
  const move = <T extends Prop>(p: T): T => {
    if (!moving.has(p)) return p;
    if (p === root) return target as T;
    return { ...p, ...moved(p, dx, dy), baseHeightMeters: spatialBottom(world, p) + dz };
  };
  return checked({
    ...world,
    field: {
      ...world.field,
      bodies: world.field.bodies.map(move),
      balls: world.field.balls.map(move),
    },
  });
}

export function translateRoboticsObject(
  world: RoboticsWorldDocument,
  input: RoboticsObjectKey,
  dx: number,
  dy: number,
  followSupports = false,
): RoboticsWorldDocument {
  if (![dx, dy].every(Number.isFinite)) throw new Error('Смещение должно быть конечным числом.');
  const key = assertKey(world, input);
  if (followSupports && isRoboticsWorldV3(world) && world.physicsProfile === 'rigid-body-3d-v1') {
    const root =
      world.field.bodies.find((p) => key === 'body:' + p.id) ??
      world.field.balls.find((p) => key === 'ball:' + p.id);
    if (root) return dragLoad(world, root, dx, dy);
  }
  const transform = (point: RoboticsPoint): RoboticsPoint => moved(point, dx, dy);
  return checked(
    {
      ...world,
      initialPose:
        key === 'robot'
          ? { ...world.initialPose, ...transform(world.initialPose) }
          : world.initialPose,
      field: {
        ...world.field,
        obstacles: world.field.obstacles.map((item) =>
          key === `wall:${item.id}` ? { ...item, ...transform(item) } : item,
        ),
        balls: world.field.balls.map((item) =>
          key === `ball:${item.id}` ? { ...item, ...transform(item) } : item,
        ),
        ...(world.field.bodies
          ? {
              bodies: world.field.bodies.map((item) =>
                key === `body:${item.id}` ? { ...item, ...transform(item) } : item,
              ),
            }
          : {}),
        floorMarks: world.field.floorMarks.map((mark) =>
          markMatches(mark, key) ? translateStroke(world.field.obstacles, mark, transform) : mark,
        ),
        ...(world.field.visuals
          ? {
              visuals: world.field.visuals.map((item) =>
                key === `decoration:${item.id}` ? { ...item, ...transform(item) } : item,
              ),
            }
          : {}),
      },
    },
    key.startsWith('wall:') ? world : undefined,
  );
}
export function rotateRoboticsObject(
  world: RoboticsWorldDocument,
  input: RoboticsObjectKey,
  deltaRadians: number,
): RoboticsWorldDocument {
  if (!Number.isFinite(deltaRadians)) throw new Error('Угол должен быть конечным числом.');
  const key = assertKey(world, input);
  if (isRoboticsObjectLocked(world, key)) return world;
  const marks = world.field.floorMarks.filter((mark) => markMatches(mark, key));
  const first = marks[0];
  if (
    marks.length === 1 &&
    first?.kind === 'area' &&
    first.zone &&
    first.zone.role !== 'checkpoint'
  ) {
    const zone = {
      ...first.zone,
      headingRadians: angle((first.zone.headingRadians ?? 0) + deltaRadians),
    };
    return checked({
      ...world,
      field: {
        ...world.field,
        floorMarks: world.field.floorMarks.map((m) => (m === first ? { ...first, zone } : m)),
      },
    });
  }
  if (marks.some((mark) => mark.kind === 'area'))
    throw new Error('Цветная зона остаётся прямоугольной.');
  const pivot =
    first && first.kind !== 'area'
      ? (first.groupPivot ?? {
          xMeters: (first.start.xMeters + first.end.xMeters) / 2,
          yMeters: (first.start.yMeters + first.end.yMeters) / 2,
        })
      : null;
  return checked(
    {
      ...world,
      initialPose:
        key === 'robot'
          ? {
              ...world.initialPose,
              headingRadians: angle(world.initialPose.headingRadians + deltaRadians),
            }
          : world.initialPose,
      field: {
        ...world.field,
        balls: world.field.balls.map((item) =>
          key === `ball:${item.id}`
            ? { ...item, headingRadians: angle((item.headingRadians ?? 0) + deltaRadians) }
            : item,
        ),
        obstacles: world.field.obstacles.map((item) =>
          key === `wall:${item.id}`
            ? { ...item, headingRadians: angle((item.headingRadians ?? 0) + deltaRadians) }
            : item,
        ),
        ...(world.field.bodies
          ? {
              bodies: world.field.bodies.map((item) =>
                key === `body:${item.id}`
                  ? { ...item, headingRadians: angle(item.headingRadians + deltaRadians) }
                  : item,
              ),
            }
          : {}),
        floorMarks: world.field.floorMarks.map((mark) =>
          markMatches(mark, key) && pivot
            ? {
                ...transformMark(mark, (point) => rotated(point, pivot, deltaRadians)),
                ...(mark.groupPivot ? { groupPivot: { ...pivot } } : {}),
                ...(mark.tileWidthMeters || mark.backingMeters || mark.label === 'Плитка трассы'
                  ? { tileHeadingRadians: angle((mark.tileHeadingRadians ?? 0) + deltaRadians) }
                  : {}),
              }
            : mark,
        ),
        ...(world.field.visuals
          ? {
              visuals: world.field.visuals.map((item) =>
                key === `decoration:${item.id}`
                  ? { ...item, rotationRadians: angle((item.rotationRadians ?? 0) + deltaRadians) }
                  : item,
              ),
            }
          : {}),
      },
    },
    key.startsWith('wall:') ? world : undefined,
  );
}
export function removeRoboticsObject(
  world: RoboticsWorldDocument,
  input: RoboticsObjectKey,
): RoboticsWorldDocument {
  const key = assertKey(world, input);
  if (key === 'robot') throw new Error('Робот не удаляется из проекта.');
  if (isRoboticsObjectLocked(world, key))
    throw new Error('Сначала откройте замок в карточке, чтобы удалить объект.');
  return checked({
    ...world,
    field: {
      ...world.field,
      obstacles: world.field.obstacles.filter((item) => key !== `wall:${item.id}`),
      balls: world.field.balls.filter((item) => key !== `ball:${item.id}`),
      ...(world.field.bodies
        ? { bodies: world.field.bodies.filter((item) => key !== `body:${item.id}`) }
        : {}),
      floorMarks: world.field.floorMarks.filter(
        (mark) => !markMatches(mark, key) && !(mark.surfaceId && key === 'wall:' + mark.surfaceId),
      ),
      ...(world.field.visuals
        ? {
            visuals: world.field.visuals.filter((item) => key !== `decoration:${item.id}`),
          }
        : {}),
    },
  });
}
export function nextCheckpointSequence(world: RoboticsWorldDocument): number | undefined {
  const last = world.field.floorMarks.reduce(
    (max, mark) =>
      mark.kind === 'area' && mark.zone?.role === 'checkpoint'
        ? Math.max(max, mark.zone.sequence)
        : max,
    0,
  );
  return last < 99 ? last + 1 : undefined;
}

function requireCheckpointSequence(world: RoboticsWorldDocument): number {
  const sequence = nextCheckpointSequence(world);
  if (sequence === undefined)
    throw new Error('На трассе уже есть чекпоинт №99. Измените порядок перед добавлением нового.');
  return sequence;
}

export function copyRoboticsFloorMark(
  world: RoboticsWorldDocument,
  mark: RoboticsFloorMark,
  id: string,
  groupId?: string,
): RoboticsFloorMark {
  const copy = { ...mark, id, ...(groupId ? { groupId } : {}) };
  if (copy.kind === 'area' && copy.zone?.role === 'checkpoint')
    copy.zone = { ...copy.zone, sequence: requireCheckpointSequence(world) };
  return copy;
}

export function duplicateRoboticsObject(
  world: RoboticsWorldDocument,
  input: RoboticsObjectKey,
  offset: RoboticsPoint = { xMeters: 0.1, yMeters: 0.1 },
): { world: RoboticsWorldDocument; key: RoboticsObjectKey } {
  const key = assertKey(world, input);
  if (key === 'robot') throw new Error('На поле может быть только один робот.');
  let next = world;
  let newKey: RoboticsObjectKey;
  if (key.startsWith('wall:')) {
    const item = world.field.obstacles.find((item) => key === `wall:${item.id}`)!;
    const id = nextRoboticsObjectId(world, 'wall');
    next = {
      ...world,
      field: { ...world.field, obstacles: [...world.field.obstacles, { ...item, id }] },
    };
    newKey = `wall:${id}`;
  } else if (key.startsWith('ball:')) {
    const item = world.field.balls.find((item) => key === `ball:${item.id}`)!;
    const id = nextRoboticsObjectId(world, 'ball');
    next = { ...world, field: { ...world.field, balls: [...world.field.balls, { ...item, id }] } };
    newKey = `ball:${id}`;
  } else if (key.startsWith('decoration:')) {
    const item = world.field.visuals!.find((item) => key === `decoration:${item.id}`)!;
    const id = nextRoboticsObjectId(world, 'visual');
    next = {
      ...world,
      field: {
        ...world.field,
        visuals: [...world.field.visuals!, { ...item, id }],
      },
    };
    newKey = `decoration:${id}`;
  } else if (key.startsWith('body:')) {
    const item = world.field.bodies!.find((item) => key === `body:${item.id}`)!;
    const id = nextRoboticsObjectId(world, item.kind);
    next = {
      ...world,
      field: { ...world.field, bodies: [...world.field.bodies!, { ...item, id }] },
    };
    newKey = `body:${id}`;
  } else {
    const sourceMarks = world.field.floorMarks.filter((mark) => markMatches(mark, key));
    const groupId = key.startsWith('mark-group:')
      ? nextRoboticsObjectId(world, 'stamp')
      : undefined;
    newKey = groupId ? `mark-group:${groupId}` : key;
    for (const mark of sourceMarks) {
      const id = nextRoboticsObjectId(next, 'mark');
      const copy = copyRoboticsFloorMark(next, mark, id, groupId);
      next = { ...next, field: { ...next.field, floorMarks: [...next.field.floorMarks, copy] } };
      if (!groupId) newKey = `mark:${id}`;
    }
  }
  return {
    world: translateRoboticsObject(next, newKey, offset.xMeters, offset.yMeters),
    key: newKey,
  };
}
export function createRoboticsTileStamp(
  kind: RoboticsTileStampKind,
  world: RoboticsWorldDocument,
  origin: RoboticsPoint,
  quarterTurns: number = 0,
): { world: RoboticsWorldDocument; keys: readonly RoboticsObjectKey[] } {
  if (!isRoboticsWorldV3(world)) throw new Error('Сначала включите расширенное поле.');
  if (!Number.isInteger(quarterTurns) || quarterTurns < 0 || quarterTurns > 3)
    throw new Error('Поворот плитки должен быть 0, 1, 2 или 3.');
  const size = world.field.tiles.sizeMeters;
  const pivot = moved(origin, size / 2, size / 2);
  const groupId = nextRoboticsObjectId(world, 'stamp');
  let result: RoboticsWorldDocument = world;
  const point = (x: number, y: number): RoboticsPoint =>
    rotated(moved(origin, size * x, size * y), pivot, (quarterTurns * Math.PI) / 2);
  const inverse = kind.endsWith('-inverse');
  const tile = kind.replace(/-inverse$/, '');
  if (tile === 'zone-start' || tile === 'zone-finish' || tile === 'zone-checkpoint') {
    const role = tile === 'zone-start' ? 'start' : tile === 'zone-finish' ? 'finish' : 'checkpoint';
    const sequence =
      role === 'checkpoint'
        ? requireCheckpointSequence(world)
        : (nextCheckpointSequence(world) ?? 99);
    const id = nextRoboticsObjectId(world, 'zone');
    const mark: RoboticsFloorMark = {
      kind: 'area',
      id,
      ...origin,
      widthMeters: size,
      heightMeters: size,
      label: role === 'checkpoint' ? 'Чекпоинт' : role === 'finish' ? 'Финиш' : 'Старт',
      color: role === 'checkpoint' ? '#95b4e9' : role === 'finish' ? '#ec7364' : '#33ae84',
      zone: { role, sequence, ink: false, tolerance: 45, level: 0 },
    };
    return {
      world: checked({
        ...world,
        field: { ...world.field, floorMarks: [...world.field.floorMarks, mark] },
      }),
      keys: [`mark:${id}`],
    };
  }
  const add = (start: RoboticsPoint, end: RoboticsPoint, control?: RoboticsPoint): void => {
    const common = {
      id: nextRoboticsObjectId(result, 'mark'),
      label: 'Плитка трассы',
      tileWidthMeters: size,
      tileDepthMeters: size,
      tileHeadingRadians: angle((quarterTurns * Math.PI) / 2),
      ...(inverse && result === world ? { backingMeters: size } : {}),
      groupId,
      groupPivot: pivot,
      start,
      end,
      widthMeters: 0.02,
      color: inverse ? '#ffffff' : '#1e293b',
    };
    const mark: RoboticsFloorMark = control
      ? { ...common, kind: 'curve', control }
      : { ...common, kind: 'line' };
    result = {
      ...result,
      field: { ...result.field, floorMarks: [...result.field.floorMarks, mark] },
    };
  };
  if (tile === 'diagonal') add(point(0, 0), point(1, 1));
  else if (tile === 'edge-corner') add(point(0.5, 0), point(1, 1), point(0.5, 0.5));
  else if (tile === 'turn') add(point(0, 0.5), point(0.5, 1), point(0.5, 0.5));
  else if (tile === 'straight' || tile === 'cross' || tile === 't-junction') {
    add(point(0, 0.5), point(1, 0.5));
    if (tile === 'cross') add(point(0.5, 0), point(0.5, 1));
    if (tile === 't-junction') add(point(0.5, 0.5), point(0.5, 1));
  } else throw new Error('Неизвестный штамп плитки.');
  return { world: checked(result), keys: [`mark-group:${groupId}`] };
}
export function resizeRoboticsTileField(
  world: RoboticsWorldDocument,
  columns: number,
  rows: number,
): RoboticsWorldDocument {
  if (!isRoboticsWorldV3(world)) throw new Error('Сначала включите расширенное поле.');
  if (
    ![columns, rows].every(
      (value) =>
        Number.isInteger(value) &&
        value >= ROBOTICS_TILE_LIMITS.columns.min &&
        value <= ROBOTICS_TILE_LIMITS.columns.max,
    )
  )
    throw new Error('Число плиток должно быть целым от 1 до 60.');
  const widthMeters = metres(columns * world.field.tiles.sizeMeters);
  const heightMeters = metres(rows * world.field.tiles.sizeMeters);
  // Recenter BEFORE validating the reduced field. A 5m starting pose
  // cannot be validated inside a 1.2m tile field and must never cause
  // an otherwise valid resize to be silently discarded.
  return checked({
    ...world,
    initialPose: {
      ...world.initialPose,
      xMeters: widthMeters / 2,
      yMeters: heightMeters / 2,
    },
    field: {
      ...world.field,
      widthMeters,
      heightMeters,
    },
  });
}
