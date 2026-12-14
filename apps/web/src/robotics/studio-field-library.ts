import {
  type RoboticsWorldDocument,
  type RoboticsFloorMark,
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

/** The exporter has already reflected Z and shifted the origin to the near left corner.
 * All references are converted to native, independently editable Lab document objects.
 */
export function studioScene(
  template: StudioField,
): Pick<RoboticsWorldDocument, 'field' | 'initialPose'> {
  const { width: widthMeters, depth: heightMeters } = template;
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
      });
      start = end;
    }
  }
  for (const [index, spec] of template.objects.entries()) {
    const id = 'object-' + (index + 1);
    const { variant, w, d, h, angle: headingRadians, label, mass: massKg } = spec;
    const center = point(spec.position);
    if (variant.startsWith('zone-')) {
      const corners = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
        [-1, -1],
      ].map(([i, j]) => ({
        xMeters: bounded(
          center.xMeters +
            (i! * w * Math.cos(headingRadians) - j! * d * Math.sin(headingRadians)) / 2,
          widthMeters,
        ),
        yMeters: bounded(
          center.yMeters +
            (j! * d * Math.cos(headingRadians) + i! * w * Math.sin(headingRadians)) / 2,
          heightMeters,
        ),
      }));
      stroke(label, corners, spec.color, 0.008);
      continue;
    }
    const item = items.get(variant);
    if (!item?.studio) throw new Error('В каталоге отсутствует ' + variant);
    const appearance = { ...item.studio.appearance, color: spec.color };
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
    stroke('Разметка ' + (n + 1), line.points.map(point), line.color, line.width);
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
