import {
  bodyExtents,
  isRoboticsWorldV3,
  parseRoboticsWorldDocument,
  roadSurface,
  supportBottom,
  terrainBottom,
  terrainHull,
  tilted,
  type RoboticsBall,
  type RoboticsBody,
  type RoboticsFloorMark,
  type RoboticsPoint,
  type RoboticsWorldDocument,
} from './world';

type Extent = { x: number; y: number; radius: number };
type Shift = { dx: number; dy: number };
const epsilon = 1e-9;

function corner(point: RoboticsPoint, radius = 0): Extent {
  return { x: point.xMeters, y: point.yMeters, radius };
}

function rectangle(p: RoboticsPoint, width: number, height: number, angle = 0) {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const corners: Extent[] = [];
  for (const x of [-width / 2, width / 2])
    for (const y of [-height / 2, height / 2])
      corners.push({ x: p.xMeters + c * x - s * y, y: p.yMeters + s * x + c * y, radius: 0 });
  return corners;
}

function middle(item: RoboticsPoint & { widthMeters: number; heightMeters: number }) {
  return {
    xMeters: item.xMeters + item.widthMeters / 2,
    yMeters: item.yMeters + item.heightMeters / 2,
  };
}

function strokeBounds(mark: RoboticsFloorMark, legacy: boolean) {
  if (mark.kind === 'area') {
    const center = middle(mark),
      w = mark.widthMeters,
      h = mark.heightMeters;
    return mark.zone?.role === 'checkpoint' && w === h
      ? [corner(center, w / 2)]
      : rectangle(center, w, h, mark.zone?.headingRadians);
  }
  // V3 clips painted edges at the table boundary; legacy strokes include their caps.
  const radius = legacy ? mark.widthMeters / 2 : 0;
  const points = [corner(mark.start, radius), corner(mark.end, radius)];
  if (mark.kind === 'curve') points.push(corner(mark.control));
  if (mark.groupPivot) {
    points.push(corner(mark.groupPivot));
    const w = mark.tileWidthMeters ?? mark.backingMeters;
    if (w)
      points.push(
        ...rectangle(mark.groupPivot, w, mark.tileDepthMeters ?? w, mark.tileHeadingRadians),
      );
  }
  return points;
}

function loadBounds(item: RoboticsBall | RoboticsBody) {
  if (!('kind' in item)) return [corner(item, item.radiusMeters)];
  if (tilted(item)) {
    const half = bodyExtents(item);
    return rectangle(item, 2 * half.x, 2 * half.y);
  }
  return item.kind === 'can'
    ? [corner(item, item.radiusMeters)]
    : rectangle(item, item.widthMeters, item.depthMeters, item.headingRadians);
}

// All points in a rigid group use the same translation. For the circle each
// vertex constrains that translation to a disc, including a sphere's radius.
function fit(
  points: Extent[],
  center: Shift,
  width: number,
  height: number,
  circle: boolean,
  name: string,
  locked: boolean,
): Shift {
  const fail = () => {
    if (locked)
      throw Error(
        'Сначала снимите замок с «' +
          name +
          '». После изменения размера объект окажется за краем поля.',
      );
    throw Error('«' + name + '» не помещается на поле. Выберите больший размер.');
  };
  let minX = -Infinity,
    minY = -Infinity,
    maxX = Infinity,
    maxY = Infinity;
  for (const { x, y, radius } of points) {
    minX = Math.max(minX, radius - x);
    minY = Math.max(minY, radius - y);
    maxX = Math.min(maxX, width - radius - x);
    maxY = Math.min(maxY, height - radius - y);
  }
  if (minX > maxX + epsilon || minY > maxY + epsilon) fail();
  let dx = Math.min(maxX, Math.max(minX, center.dx));
  let dy = Math.min(maxY, Math.max(minY, center.dy));
  if (circle) {
    const r = width / 2;
    for (let i = 0; i < 64; i++) {
      let fits = true;
      for (const { x, y, radius } of points) {
        const a = x + dx - r,
          b = y + dy - r,
          d = Math.hypot(a, b);
        if (d <= r - radius + epsilon) continue;
        if (locked || radius > r) fail();
        const extra = (d + radius - r) / d;
        dx -= a * extra;
        dy -= b * extra;
        fits = false;
      }
      if (fits) break;
      if (i === 63) {
        // A shape whose corners exactly touch a circular rim has only one
        // valid centre. Alternating projections can converge slowly there.
        dx = (minX + maxX) / 2;
        dy = (minY + maxY) / 2;
        if (points.some((p) => Math.hypot(p.x + dx - r, p.y + dy - r) + p.radius > r + epsilon))
          fail();
      }
    }
  }
  if (locked && (Math.abs(dx - center.dx) > epsilon || Math.abs(dy - center.dy) > epsilon)) fail();
  return { dx, dy };
}

/** Studio measures from the field centre. Lab stores distances from the lower
 * left. Translate once and validate the resulting scene as one editor action. */
export function resizeStudioField(
  world: RoboticsWorldDocument,
  widthMeters: number,
  heightMeters: number,
  circle = false,
): RoboticsWorldDocument {
  const { robot, initialPose, field } = world;
  const { table, ...source } = field;
  if (
    !Number.isFinite(widthMeters) ||
    !Number.isFinite(heightMeters) ||
    widthMeters <= 0 ||
    heightMeters <= 0
  )
    throw Error('Укажите положительные размеры поля.');
  if (circle && widthMeters !== heightMeters) throw Error('Для круга нужен один диаметр поля.');
  const center = {
    dx: (widthMeters - field.widthMeters) / 2,
    dy: (heightMeters - field.heightMeters) / 2,
  };
  const sets = new Map<string, { points: Extent[]; name: string; locked: boolean }>();
  function add(key: string, points: Extent[], name: string, locked = false) {
    const group = sets.get(key);
    if (!group) sets.set(key, { points, name, locked });
    else {
      group.points.push(...points);
      if (locked) {
        group.locked = true;
        group.name = name;
      }
    }
  }
  const walls = field.obstacles;
  const spatial = world.physicsProfile === 'rigid-body-3d-v1';
  const roadKey = (id: string) => 'wall:' + id;
  for (const wall of walls) {
    add(
      roadKey(wall.id),
      terrainHull(wall).map(({ x, y }) => ({ x, y, radius: 0 })),
      wall.label ?? wall.id,
      wall.editLocked,
    );
  }
  const loads = [...(field.bodies ?? []), ...field.balls];
  const height = new Map(
    loads.map((item) => [item.id, item.baseHeightMeters ?? terrainBottom(walls, item)]),
  );
  const base = (item: RoboticsBody | RoboticsBall) => height.get(item.id)!;
  const keys = new Map<string, string>();
  // Carry supported loads with the road or with the block beneath a stack.
  for (const item of loads.sort((a, b) => base(a) - base(b))) {
    const z = base(item);
    const road =
      z > epsilon &&
      walls.find((w) => {
        // A load with an explicit Z can sit on an elevated bridge even when
        // an unspecified Z would resolve to the floor beneath that bridge.
        if (Math.abs(terrainBottom([w], item) - z) < epsilon) return true;
        if (!w.baseHeightMeters || !item.baseHeightMeters) return false;
        const top = roadSurface([w], item.xMeters, item.yMeters, Infinity);
        return top.surfaceId === w.id && Math.abs(top.height - z) < epsilon;
      });
    const block =
      spatial &&
      z > epsilon &&
      field.bodies?.find(
        (b) =>
          keys.has(b.id) &&
          Math.hypot(b.xMeters - item.xMeters, b.yMeters - item.yMeters) < epsilon &&
          Math.abs(supportBottom(b, base(b), item) - z) < epsilon,
      );
    const key = road ? roadKey(road.id) : block ? keys.get(block.id)! : 'load:' + item.id;
    keys.set(item.id, key);
    add(key, loadBounds(item), item.label ?? item.id, item.editLocked);
  }
  const rx = Math.max(robot.bodyLengthMeters / 2, robot.wheelRadiusMeters);
  const ry = Math.max(robot.bodyWidthMeters, robot.wheelTrackMeters + robot.wheelWidthMeters) / 2;
  const a = initialPose.headingRadians;
  const footprint = rectangle(initialPose, 2 * rx + 0.00002, 2 * ry + 0.00002, a);
  footprint.push(
    corner(
      {
        xMeters:
          initialPose.xMeters +
          robot.sensorForwardMeters * Math.cos(a) -
          robot.sensorLateralMeters * Math.sin(a),
        yMeters:
          initialPose.yMeters +
          robot.sensorForwardMeters * Math.sin(a) +
          robot.sensorLateralMeters * Math.cos(a),
      },
      isRoboticsWorldV3(world) ? 0 : 0.02001,
    ),
  );
  const startRoad =
    spatial && roadSurface(walls, initialPose.xMeters, initialPose.yMeters).surfaceId;
  const startKey = startRoad ? roadKey(startRoad) : 'robot';
  add(startKey, footprint, 'Старт робота', field.robotEditLocked);
  function markKey(m: RoboticsFloorMark) {
    if (m.surfaceId) return roadKey(m.surfaceId);
    if (m.kind === 'area' && m.zone?.level) {
      // Elevated gates have a level instead of a surfaceId. Keep the lower
      // route independent when two decks cross at the same XY coordinates.
      const point = middle(m);
      for (const wall of walls) {
        const top = roadSurface([wall], point.xMeters, point.yMeters, Infinity);
        if (top.surfaceId && Math.abs(top.height - m.zone.level) < epsilon) return roadKey(wall.id);
      }
    }
    return 'mark:' + (m.groupId ?? m.id);
  }
  for (const m of field.floorMarks)
    add(markKey(m), strokeBounds(m, !isRoboticsWorldV3(world)), m.label ?? m.id, m.editLocked);
  for (const v of field.visuals ?? []) {
    const p = middle(v);
    // The image editor also requires the unrotated source frame to fit.
    const corners =
      v.kind === 'circle'
        ? [corner(p, v.widthMeters / 2)]
        : rectangle(p, v.widthMeters, v.heightMeters, v.rotationRadians);
    if (v.rotationRadians && v.kind !== 'circle')
      corners.push(...rectangle(p, v.widthMeters, v.heightMeters));
    add('visual:' + v.id, corners, v.label ?? v.text ?? 'Рисунок');
  }
  const shifts = new Map<string, Shift>();
  for (const [key, g] of sets)
    shifts.set(key, fit(g.points, center, widthMeters, heightMeters, circle, g.name, g.locked));
  function moved<T extends RoboticsPoint>(p: T, key: string): T {
    const { dx, dy } = shifts.get(key)!;
    const clean = (n: number, limit: number) =>
      Math.abs(n) < epsilon ? 0 : Math.abs(n - limit) < epsilon ? limit : n;
    return {
      ...p,
      xMeters: clean(p.xMeters + dx, widthMeters),
      yMeters: clean(p.yMeters + dy, heightMeters),
    };
  }
  const floorMarks = field.floorMarks.map((m): RoboticsFloorMark => {
    const key = markKey(m);
    if (m.kind === 'area') return moved(m, key);
    return {
      ...m,
      start: moved(m.start, key),
      end: moved(m.end, key),
      ...(m.kind === 'curve' ? { control: moved(m.control, key) } : {}),
      ...(m.groupPivot ? { groupPivot: moved(m.groupPivot, key) } : {}),
    };
  });
  const result = parseRoboticsWorldDocument({
    ...world,
    initialPose: moved(initialPose, startKey),
    field: {
      ...source,
      widthMeters,
      heightMeters,
      ...(circle ? { table: 'circle', ...(table !== 'circle' ? { border: false } : {}) } : {}),
      obstacles: walls.map((w) => moved(w, roadKey(w.id))),
      balls: field.balls.map((b) => moved(b, keys.get(b.id)!)),
      ...(field.bodies ? { bodies: field.bodies.map((b) => moved(b, keys.get(b.id)!)) } : {}),
      ...(field.visuals ? { visuals: field.visuals.map((v) => moved(v, 'visual:' + v.id)) } : {}),
      floorMarks,
    },
  });
  if (!result.ok) throw Error('Не удалось изменить размер поля. ' + result.message);
  return result.world;
}
