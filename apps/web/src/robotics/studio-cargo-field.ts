import { STUDIO_EV3_ROBOT } from '@asa-lab/robotics/document';
import type {
  RoboticsBody,
  RoboticsRectObstacle,
  RoboticsFloorMark,
  RoboticsFieldDecoration,
  RoboticsBall,
  RoboticsWorldDocument,
  RoboticsCourseZone,
} from '@asa-lab/robotics/world-document';
import { FIELD_CATALOG, buildCatalogBall, buildCatalogBody } from './field-object-presets';

const blue = '#356aa4',
  ochre = '#d98a25',
  green = '#198068',
  charcoal = '#243349';
const xy = (xMeters: number, yMeters: number) => ({ xMeters, yMeters });
const start = { ...xy(1.6, 2), headingRadians: 0 };

// This is a regular editable scene. The underpass and the freight deck share
// the same horizontal coordinates and are differentiated by height alone.
export function cargoTerminal() {
  const label = 'Грузовой терминал';
  const obstacles: RoboticsRectObstacle[] = [],
    bodies: RoboticsBody[] = [],
    balls: RoboticsBall[] = [];
  const floorMarks: RoboticsFloorMark[] = [],
    visuals: RoboticsFieldDecoration[] = [];
  function line(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    color = charcoal,
    surfaceId: string | null = null,
    widthMeters = 0.025,
  ) {
    floorMarks.push({
      kind: 'line',
      id: 'path-' + floorMarks.length,
      start: xy(ax, ay),
      end: xy(bx, by),
      color,
      widthMeters,
      surfaceId,
    });
  }
  function bay(x: number, y: number, w: number, h: number, text: string, color: string) {
    const x0 = x - w / 2,
      y0 = y - h / 2,
      x1 = x + w / 2,
      y1 = y + h / 2;
    line(x0, y0, x1, y0, color);
    line(x1, y0, x1, y1, color);
    line(x1, y1, x0, y1, color);
    line(x0, y1, x0, y0, color);
    visuals.push({
      id: 'legend-' + visuals.length,
      kind: 'text',
      text,
      xMeters: x0,
      yMeters: y1 + 0.08,
      widthMeters: w,
      heightMeters: 0.16,
      strokeColor: color,
      fillColor: '#ffffff',
      fillEnabled: false,
    });
  }
  function zone(x: number, y: number, role: RoboticsCourseZone['role'], sequence = 1, level = 0) {
    const width = role === 'start' ? 0.32 : 0.48;
    floorMarks.push({
      id: role + '-' + sequence,
      kind: 'area',
      ...xy(x - width / 2, y - width / 2),
      widthMeters: width,
      heightMeters: width,
      color: role === 'finish' ? ochre : role === 'start' ? green : blue,
      zone: { role, sequence, level, ink: false, tolerance: 45 },
    });
  }
  function road(
    id: string,
    label: string,
    from: number,
    to: number,
    bottom: number,
    top: number,
    descending = false,
  ) {
    const ramp = id.startsWith('incline');
    obstacles.push({
      id,
      label,
      ...xy(5.4, from),
      widthMeters: 1.2,
      heightMeters: to - from,
      verticalHeightMeters: top - bottom,
      baseHeightMeters: bottom,
      headingRadians: descending ? Math.PI : 0,
      appearance: {
        variantId: ramp ? 'ramp-30' : 'platform-30',
        material: 'wood',
        color: ramp ? '#c5d6e8' : '#dce6ee',
      },
    });
    if (ramp && bottom > 0) {
      obstacles.push({
        id: id + '-base',
        label: 'Основание · ' + label,
        ...xy(5.4, from),
        widthMeters: 1.2,
        heightMeters: to - from,
        verticalHeightMeters: bottom,
        baseHeightMeters: 0,
        headingRadians: 0,
        appearance: { variantId: 'platform-30', material: 'wood', color: '#91abc6' },
      });
    }
    for (const x of [5.47, 6, 6.53]) line(x, from, x, to, x === 6 ? charcoal : blue, id);
  }
  // The 12% grade joins three landings. Split the main deck from the piers
  // so that it has 32 cm of actual free space underneath.
  road('incline-1', 'Подъём 1', 2, 3, 0, 0.12);
  road('pier-1', 'Первый ярус', 3, 3.5, 0, 0.12);
  road('incline-2', 'Подъём 2', 3.5, 4.5, 0.12, 0.24);
  road('pier-2', 'Второй ярус', 4.5, 5, 0, 0.24);
  road('incline-3', 'Подъём 3', 5, 6, 0.24, 0.36);
  road('bridge', 'Грузовой мост', 6, 7, 0.32, 0.36);
  road('incline-down-3', 'Спуск 3', 7, 8, 0.24, 0.36, true);
  road('pier-3', 'Верхняя разгрузка', 8, 8.5, 0, 0.24);
  road('incline-down-2', 'Спуск 2', 8.5, 9.5, 0.12, 0.24, true);
  road('pier-4', 'Нижняя разгрузка', 9.5, 10, 0, 0.12);
  road('incline-down-1', 'Спуск 1', 10, 11, 0, 0.12, true);
  for (const y of [6, 6.92]) {
    obstacles.push({
      id: 'support-' + (y === 6 ? 'a' : 'b'),
      label: 'Опора моста',
      ...xy(5.4, y),
      widthMeters: 1.2,
      heightMeters: 0.08,
      verticalHeightMeters: 0.32,
      baseHeightMeters: 0,
      headingRadians: 0,
      appearance: { variantId: 'platform-30', material: 'wood', color: '#7494b5' },
    });
  }
  line(6, 0.65, 6, 2);
  line(6, 11, 6, 11.55);
  line(1.1, 6.5, 10.9, 6.5);
  zone(1.6, 2, 'start');
  zone(6, 3.25, 'checkpoint', 1, 0.12);
  zone(6, 6.5, 'checkpoint', 2, 0.36);
  zone(6, 11.42, 'checkpoint', 3);
  zone(6, 6.5, 'checkpoint', 4, 0);
  zone(10.9, 6.5, 'finish');
  bay(1.9, 2, 1.8, 1, 'A1   Погрузка', green);
  bay(3.9, 2, 1.4, 1, 'A2   Склад', blue);
  bay(2.6, 4.2, 3.2, 1.4, 'B   Штабели', ochre);
  bay(2.6, 9, 3.2, 2.4, 'C   Сортировка', green);
  bay(9.4, 9, 3.2, 2.4, 'D   Приёмка', blue);
  bay(9.4, 3.2, 3.2, 3.6, 'E   Мячи', ochre);

  function crate(
    id: string,
    x: number,
    y: number,
    base: number,
    size: number,
    massKg: number,
    color: string,
    fixed = false,
  ) {
    bodies.push({
      id,
      kind: 'box',
      label: fixed ? 'Подставка' : id === 'cargo' ? 'Груз 60 г' : 'Ящик ' + id,
      ...xy(x, y),
      headingRadians: 0,
      widthMeters: size,
      depthMeters: size,
      heightMeters: fixed ? 0.04 : size,
      ...(base ? { baseHeightMeters: base } : {}),
      ...(fixed ? { fixed: true } : {}),
      massKg,
      contactFrictionCoefficient: 0.5,
      slidingFrictionCoefficient: 0.3,
      restitution: 0,
      appearance: { variantId: 'block-wood', material: 'wood', color, massMode: 'manual' },
    });
  }
  crate(
    'cargo',
    start.xMeters + STUDIO_EV3_ROBOT.bodyLengthMeters / 2 + 0.023,
    start.yMeters,
    0,
    0.04,
    0.06,
    ochre,
  );
  crate('target', 1.965, 2, 0, 0.2, 3, blue, true);
  for (let i = 0; i < 3; i++) {
    crate('A' + (i + 1), 3.5 + i * 0.4, 2, 0, 0.04, 0.06, [green, blue, ochre][i]!);
    for (let j = 0; j <= i; j++)
      crate(
        'B' + (i + 1) + '-' + (j + 1),
        1.6 + i,
        4.2,
        0.12 * j,
        0.12,
        0.42,
        [blue, green, ochre][j]!,
      );
  }
  for (const [x, prefix] of [
    [1.6, 'C'],
    [8.4, 'D'],
  ] as const) {
    for (let i = 0; i < 3; i++) {
      const variant = FIELD_CATALOG.find(
        (o) => o.id === (i === 1 ? 'can-330-full' : 'can-330-empty'),
      )!;
      bodies.push(buildCatalogBody('can', prefix + '-can-' + i, xy(x + i, 8.4), variant));
      crate(prefix + (i + 1), x + i, 9.6, 0, 0.08, 0.28, [green, blue, ochre][i]!);
    }
  }
  for (const [i, variant] of FIELD_CATALOG.filter((o) => o.kind === 'ball' && o.studio).entries()) {
    balls.push(
      buildCatalogBall('ball-' + i, xy(8.4 + (i % 3), 2.5 + Math.floor(i / 3) * 1.4), variant),
    );
  }
  const scene: Pick<RoboticsWorldDocument, 'field' | 'initialPose'> = {
    initialPose: start,
    field: {
      widthMeters: 12,
      heightMeters: 12,
      templateLabel: label,
      gridMeters: 0.2,
      surface: 'wood',
      floorColor: '#fafaf6',
      tiles: { enabled: false, sizeMeters: 0.3 },
      border: true,
      checkpointOrder: true,
      obstacles,
      bodies,
      balls,
      floorMarks,
      visuals,
    },
  };
  return {
    id: 'asa-cargo',
    label,
    size: '12 × 12 м',
    scene,
    description:
      'EV3 переносит груз 60 г на синюю подставку в зоне A1. Программа проверяет захват и измеряет путь по углу поворота колеса. Загрузите задание целиком и нажмите «Запустить». Для самостоятельных заездов пройдите три подъёма, спуститесь и вернитесь под мост. На складе можно переставлять ящики по одному и стопками.',
  };
}
