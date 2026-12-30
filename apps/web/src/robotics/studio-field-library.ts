import {
  surfaceAtPoint,
  type RoboticsWorldDocument,
  type RoboticsFloorMark,
  type RoboticsCourseMark,
  type RoboticsPoint,
  type RoboticsBall,
  type RoboticsBody,
  type RoboticsRectObstacle,
  type RoboticsFieldDecoration,
} from '@asa-lab/robotics/world-document';
import {
  FIELD_CATALOG,
  buildCatalogBall,
  buildCatalogBody,
  buildCatalogWall,
} from './field-object-presets';
import data from './assets/studio-fields.json';

export const studioFields = data;
export type StudioField = (typeof studioFields)[number];
const point = (p: number[]): RoboticsPoint => ({ xMeters: p[0]!, yMeters: p[1]! });
const bounded = (value: number, limit: number) => Math.min(limit, Math.max(0, value));
const items = new Map(FIELD_CATALOG.map((item) => [item.id, item]));

// Older Studio imports predate suctionSurface. Never infer a sealed face
// from a material, variant or field name alone.
export function legacySealedTop(field: RoboticsWorldDocument['field'], body: RoboticsBody) {
  const finish = body.appearance;
  if (
    body.kind !== 'box' ||
    finish?.material !== 'foam' ||
    finish.suctionSurface !== undefined ||
    body.fixed ||
    body.tiltXRadians ||
    body.tiltYRadians ||
    body.baseHeightMeters
  )
    return false;
  const template = studioFields.find(
    (t) =>
      t.id.includes('arm-') &&
      t.label === field.templateLabel &&
      t.width === field.widthMeters &&
      t.depth === field.heightMeters,
  );
  return (
    template?.objects.some(
      (spec, i) =>
        body.id === 'object-' + (i + 1) &&
        spec.variant.startsWith('foam-') &&
        spec.variant === finish.variantId &&
        spec.color === finish.color &&
        spec.label === body.label &&
        spec.position[0] === body.xMeters &&
        spec.position[1] === body.yMeters &&
        spec.angle === body.headingRadians &&
        spec.mass === body.massKg &&
        spec.w === body.widthMeters &&
        spec.d === body.depthMeters &&
        spec.h === body.heightMeters,
    ) ?? false
  );
}

// The old export simplified the B1 and H1 approaches. Recreate the Studio sample
// intervals in field coordinates (H1 also exists as a cropped training course).
function campusPath(points: RoboticsPoint[]) {
  if (points.length <= 2) return points;
  const start = points[0]!;
  const end = points[points.length - 1]!;
  const length = end.yMeters - start.yMeters;
  const count = Math.abs(length - 3.3) < 1e-6 ? 160 : Math.abs(length - 1.65) < 1e-6 ? 80 : 0;
  if (!count || start.xMeters !== end.xMeters) return points;
  const amplitude = count === 160 ? 0.18 : 0.065;
  return Array.from({ length: count + 1 }, (_, step) => {
    const t = step / count;
    return {
      xMeters: start.xMeters + amplitude * Math.sin(2 * Math.PI * t) * Math.sin(Math.PI * t) ** 2,
      yMeters: start.yMeters + length * t,
    };
  });
}

/** The exporter has already reflected Z and shifted the origin to the near left corner.
 * All references are converted to native, independently editable Lab document objects.
 */
export function studioScene(
  template: StudioField,
): Pick<RoboticsWorldDocument, 'field' | 'initialPose'> {
  const { width: widthMeters, depth: heightMeters } = template;
  const campus = template.id === 'campus-v24' || template.id === 'campus-levels-v24';
  const obstacles: RoboticsRectObstacle[] = [],
    balls: RoboticsBall[] = [],
    bodies: RoboticsBody[] = [];
  const floorMarks: RoboticsFloorMark[] = [],
    visuals: RoboticsFieldDecoration[] = [];
  function stroke(label: string, points: RoboticsPoint[], color: string, width: number) {
    const first = points[0];
    if (!first) return;
    const groupId = 'route-' + (floorMarks.length + 1);
    const groupPivot = {
      xMeters: points.reduce((sum, p) => sum + p.xMeters, 0) / points.length,
      yMeters: points.reduce((sum, p) => sum + p.yMeters, 0) / points.length,
    };
    // Each ramp and deck has its own straight centre line. The approach,
    // station outlines and the route beneath a moved bridge stay on the floor.
    const surfaceId = campus && points.length === 2 ? surfaceAtPoint(obstacles, groupPivot) : null;
    let start = first;
    for (const end of points.slice(1)) {
      if (Math.hypot(end.xMeters - start.xMeters, end.yMeters - start.yMeters) < 0.001) continue;
      floorMarks.push({
        kind: 'line',
        id: 'stroke-' + (floorMarks.length + 1),
        label,
        start,
        end,
        color,
        widthMeters: width,
        groupId,
        groupPivot,
        ...(campus ? { surfaceId } : {}),
      });
      start = end;
    }
  }
  let sequence = 0;
  for (const [index, spec] of template.objects.entries()) {
    const id = 'object-' + (index + 1);
    const { variant, w, d, h, angle: headingRadians, label, mass: massKg } = spec;
    const center = point(spec.position);
    if (variant.startsWith('zone-')) {
      const role =
        variant === 'zone-start' ? 'start' : variant === 'zone-finish' ? 'finish' : 'checkpoint';
      const width = Math.min(w, widthMeters),
        height = Math.min(d, heightMeters);
      floorMarks.push({
        kind: 'area',
        id,
        label,
        color: spec.color,
        widthMeters: width,
        heightMeters: height,
        xMeters: bounded(center.xMeters - width / 2, widthMeters - width),
        yMeters: bounded(center.yMeters - height / 2, heightMeters - height),
        zone: {
          role,
          sequence: role === 'checkpoint' ? ++sequence : 1,
          level: spec.base ?? 0,
          tolerance: 45,
          ink: false,
        },
      });
      continue;
    }
    const item = items.get(variant);
    if (!item?.studio) throw new Error('В каталоге отсутствует ' + variant);
    const appearance = {
      ...item.studio.appearance,
      color: spec.color,
      ...(template.id.includes('arm-') && variant.startsWith('foam-')
        ? { suctionSurface: 'sealed-top' as const }
        : {}),
    };
    const lower = { xMeters: center.xMeters - w / 2, yMeters: center.yMeters - d / 2 };
    const common = { id, label, appearance, massKg };
    if (item.kind === 'wall') {
      obstacles.push({
        ...buildCatalogWall(id, lower, item),
        ...common,
        widthMeters: w,
        heightMeters: d,
        verticalHeightMeters: h,
        headingRadians,
        ...(spec.base ? { baseHeightMeters: spec.base } : {}),
      });
    } else if (item.kind === 'ball') {
      balls.push({ ...buildCatalogBall(id, center, item), ...common, radiusMeters: spec.r });
    } else if (template.id === 'pusher' && variant === 'cup-inverted') {
      // In the planar model the elevated ball starts on a fixed support.
      obstacles.push({
        ...common,
        ...lower,
        widthMeters: w,
        heightMeters: d,
        verticalHeightMeters: template.objects.find((o) => o.variant === 'ball-pool-50')?.base || h,
        headingRadians,
        appearance: { ...appearance, variantId: 'cup-support' },
      });
    } else {
      const body = buildCatalogBody(item.kind, id, center, item);
      const base = { ...body, ...common, heightMeters: h, headingRadians };
      bodies.push(
        body.kind === 'can'
          ? { ...base, kind: 'can', radiusMeters: spec.r }
          : { ...base, kind: 'box', widthMeters: w, depthMeters: d },
      );
    }
  }
  for (const [n, line] of template.strokes.entries()) {
    const points = line.points.map(point);
    stroke('Разметка ' + (n + 1), campus ? campusPath(points) : points, line.color, line.width);
  }
  for (const [n, text] of template.texts.entries()) {
    const position = point(text.position);
    const h = Math.min(heightMeters, Math.max(0.02, text.size));
    const w = Math.min(widthMeters, h * Math.max(1, text.text.length * 0.68));
    visuals.push({
      id: 'legend-' + (n + 1),
      kind: 'text',
      text: text.text,
      xMeters: bounded(position.xMeters - w / 2, widthMeters - w),
      yMeters: bounded(position.yMeters - h / 2, heightMeters - h),
      widthMeters: w,
      heightMeters: h,
      strokeColor: text.color,
      fillColor: '#ffffff',
      fillEnabled: false,
      rotationRadians: text.angle,
    });
  }
  return {
    field: {
      widthMeters,
      heightMeters,
      templateLabel: template.label,
      // Studio's start lock only applies during playback, already guarded by the editor.
      ...(campus ? { border: true, checkpointOrder: true } : {}),
      ...(template.id === 'line-network' || template.id.includes('arm-')
        ? { checkpointOrder: false }
        : {}),
      ...(template.circle ? { table: 'circle' as const } : {}),
      gridMeters: template.grid,
      tiles: { sizeMeters: 0.3, enabled: false },
      surface: 'smooth',
      floorColor: template.color,
      obstacles,
      balls,
      bodies,
      floorMarks,
      visuals,
    },
    initialPose: { ...point(template.start), headingRadians: template.start[2]! },
  };
}

// Training courses, not certified competition layouts. Keep the imported
// Studio identifiers intact so saved lessons can still resolve their fields.
const trainingBase = {
  width: 2.4,
  depth: 1.8,
  size: '2,4 × 1,8 м',
  grid: 0.3,
  circle: false,
  color: '#ffffff',
  texts: [],
};
export const trainingCourses: StudioField[] = [
  {
    ...trainingBase,
    id: 'asa-sprint',
    label: 'Линия · скоростная восьмёрка',
    description:
      'Пройдите оба кольца по чёрной линии шириной 20 мм. На пересечении продолжайте прямо. Отсчёт круга начинается с синей метки.',
    start: [0.3, 0.9, Math.PI / 2],
    objects: [],
    strokes: [
      {
        width: 0.02,
        color: '#182232',
        points: Array.from({ length: 97 }, (_, i) => {
          const t = (i * Math.PI) / 48;
          return [1.2 - 0.9 * Math.cos(t), 0.9 + 0.61 * Math.sin(2 * t)];
        }),
      },
      {
        width: 0.015,
        color: '#2479cc',
        points: [
          [0.15, 0.9],
          [0.26, 0.9],
        ],
      },
    ],
  },
  {
    ...trainingBase,
    id: 'asa-bowling',
    label: 'Робобоулинг · шесть кеглей',
    description:
      'Сдвиньте мяч с линии подачи и выбейте как можно больше банок из треугольника. Робот должен остановиться перед красной чертой.',
    start: [0.27, 0.9, 0],
    objects: [
      {
        variant: 'ball-pool-70',
        label: 'Мяч',
        position: [0.61, 0.9],
        base: 0,
        angle: 0,
        w: 0,
        d: 0,
        h: 0.07,
        r: 0.035,
        color: '#ef662f',
        mass: 0.009,
      },
      ...[0, 1, 2].flatMap((row) =>
        Array.from({ length: row + 1 }, (_, col) => ({
          variant: 'can-330-empty',
          label: 'Кегля ' + (1 + (row * (row + 1)) / 2 + col),
          position: [1.36 + 0.105 * row, 0.9 + 0.12 * (col - row / 2)],
          base: 0,
          angle: 0,
          w: 0,
          d: 0,
          h: 0.1152,
          r: 0.03315,
          color: '#70bccc',
          mass: 0.013,
        })),
      ),
    ],
    strokes: [
      {
        width: 0.015,
        color: '#cf374c',
        points: [
          [0.98, 0.35],
          [0.98, 1.45],
        ],
      },
      {
        width: 0.012,
        color: '#2465ad',
        points: [
          [1.23, 0.9],
          [1.69, 0.6],
          [1.69, 1.2],
          [1.23, 0.9],
        ],
      },
    ],
  },
];

// Before course timing was added, Studio stamps were exported as four grouped strokes.
// Offer a reversible conversion only for complete original frames. Never infer a zone from freehand lines.
export function legacyStudioCourse(field: RoboticsWorldDocument['field']) {
  const groups = new Map<string, RoboticsFloorMark[]>();
  let sequence = 0;
  for (const mark of field.floorMarks) {
    if (mark.kind === 'area' && mark.zone?.role === 'checkpoint')
      sequence = Math.max(sequence, mark.zone.sequence);
    if (!mark.groupId || !/^(?:route|stamp)-[1-9]\d*$/.test(mark.groupId)) continue;
    const group = groups.get(mark.groupId) ?? [];
    group.push(mark);
    groups.set(mark.groupId, group);
  }
  const template = studioFields.find(
    (t) =>
      t.label === field.templateLabel &&
      t.width === field.widthMeters &&
      t.depth === field.heightMeters,
  );
  const changes = new Map<string, RoboticsCourseMark>();
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  for (const [group, marks] of groups) {
    const stamp = group.startsWith('stamp-');
    const first = marks[0];
    if (!first || first.kind !== 'line' || marks.length !== 4 || !first.label) continue;
    const lines = marks.filter((m) => m.kind === 'line');
    if (
      lines.length !== 4 ||
      lines.some((m, i) => {
        const next = lines[(i + 1) % 4]!;
        return (
          !(stamp ? /^mark-[1-9]\d*$/ : /^stroke-[1-9]\d*$/).test(m.id) ||
          m.widthMeters !== 0.008 ||
          m.color !== first.color ||
          m.label !== first.label ||
          m.backingMeters !== undefined ||
          !m.groupPivot ||
          !close(m.end.xMeters, next.start.xMeters) ||
          !close(m.end.yMeters, next.start.yMeters) ||
          !(close(m.start.xMeters, m.end.xMeters) || close(m.start.yMeters, m.end.yMeters))
        );
      })
    )
      continue;
    const xs = lines.map((m) => m.start.xMeters),
      ys = lines.map((m) => m.start.yMeters);
    const x = Math.min(...xs),
      y = Math.min(...ys),
      w = Math.max(...xs) - x,
      h = Math.max(...ys) - y;
    if (
      w < 0.02 ||
      h < 0.02 ||
      lines.some(
        (m) =>
          !close(Math.abs(m.start.xMeters - x - w / 2), w / 2) ||
          !close(Math.abs(m.start.yMeters - y - h / 2), h / 2),
      ) ||
      new Set(
        lines.map(
          (m) => Number(m.start.xMeters > x + w / 2) + 2 * Number(m.start.yMeters > y + h / 2),
        ),
      ).size !== 4
    )
      continue;
    let role: RoboticsCourseMark['zone']['role'];
    let level = 0;
    if (stamp) {
      if (!close(w, h)) continue;
      if (first.label === 'Старт' && first.color === '#299b79') role = 'start';
      else if (first.label === 'Финиш' && first.color === '#ce635f') role = 'finish';
      else if (first.label === 'Контрольная зона' && first.color === '#6b8deb') role = 'checkpoint';
      else continue;
    } else {
      const item = template?.objects.find(
        (o) =>
          o.variant.startsWith('zone-') &&
          o.label === first.label &&
          o.color === first.color &&
          close(x, Math.max(0, o.position[0]! - o.w / 2)) &&
          close(x + w, Math.min(field.widthMeters, o.position[0]! + o.w / 2)) &&
          close(y, Math.max(0, o.position[1]! - o.d / 2)) &&
          close(y + h, Math.min(field.heightMeters, o.position[1]! + o.d / 2)),
      );
      if (!item) continue;
      role =
        item.variant === 'zone-start'
          ? 'start'
          : item.variant === 'zone-finish'
            ? 'finish'
            : 'checkpoint';
      level = item.base ?? 0;
    }
    if (role === 'checkpoint' && sequence >= 99) continue;
    changes.set(group, {
      kind: 'area',
      id: first.id,
      label: first.label,
      color: first.color,
      xMeters: x,
      yMeters: y,
      widthMeters: w,
      heightMeters: h,
      zone: {
        role,
        level,
        sequence: role === 'checkpoint' ? ++sequence : 1,
        tolerance: 45,
        ink: false,
      },
    });
  }
  if (!changes.size) return null;
  const floorMarks = field.floorMarks.flatMap<RoboticsFloorMark>((m) => {
    const zone = m.groupId && changes.get(m.groupId);
    return !zone ? [m] : zone.id === m.id ? [zone] : [];
  });
  return {
    count: changes.size,
    field: {
      ...field,
      floorMarks,
      ...(field.checkpointOrder === undefined &&
      (template?.id === 'line-network' || template?.id.includes('arm-'))
        ? { checkpointOrder: false }
        : {}),
    },
  };
}
