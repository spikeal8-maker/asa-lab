import {
  courseCoordinates,
  isCourseMark,
  markObstacles,
  roadSurface,
  terrainHeight,
} from '@asa-lab/robotics/world-document';
import type {
  RoboticsFloorMark,
  RoboticsPoint,
  RoboticsPose,
  RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';
import { integrateRoboticsPose } from '@asa-lab/robotics/world-physics';

// Park the fork folded toward the brick in both assembly and field views.
export const EV3_PARK_ANGLE = 105;

const wheelRadius = 0.028;
const wheelTrack = 0.1312;
const sensorForward = 0.04179;

export function stepEv3Preview(pose: RoboticsPose, bDegrees: number, cDegrees: number) {
  const bTravel = (bDegrees * Math.PI * wheelRadius) / 180;
  const cTravel = (cDegrees * Math.PI * wheelRadius) / 180;
  return integrateRoboticsPose(
    pose,
    {
      linearMetersPerSecond: (bTravel + cTravel) / 2,
      angularRadiansPerSecond: (cTravel - bTravel) / wheelTrack,
    },
    1,
  );
}

export function ev3SensorPoint(pose: RoboticsPose, index = 0): RoboticsPoint {
  // Index zero remains S3 for existing programs. S2 is its left counterpart.
  const sensorLateral = index === 1 ? 0.059 : -0.059;
  const cosine = Math.cos(pose.headingRadians);
  const sine = Math.sin(pose.headingRadians);
  return {
    xMeters: pose.xMeters + sensorForward * cosine - sensorLateral * sine,
    yMeters: pose.yMeters + sensorForward * sine + sensorLateral * cosine,
  };
}

function midpoint(a: RoboticsPoint, b: RoboticsPoint): RoboticsPoint {
  return { xMeters: (a.xMeters + b.xMeters) / 2, yMeters: (a.yMeters + b.yMeters) / 2 };
}

function distanceToSegment(point: RoboticsPoint, a: RoboticsPoint, b: RoboticsPoint): number {
  const dx = b.xMeters - a.xMeters;
  const dy = b.yMeters - a.yMeters;
  const px = point.xMeters - a.xMeters;
  const py = point.yMeters - a.yMeters;
  const squaredLength = dx * dx + dy * dy;
  const t = squaredLength ? Math.max(0, Math.min(1, (px * dx + py * dy) / squaredLength)) : 0;
  return Math.hypot(px - t * dx, py - t * dy);
}

function intersectsCurve(
  point: RoboticsPoint,
  start: RoboticsPoint,
  control: RoboticsPoint,
  end: RoboticsPoint,
  radius: number,
): boolean {
  // Half the distance from the control point to the chord midpoint bounds
  // the deviation between the quadratic Bézier and its straight chord.
  const center = midpoint(start, end);
  const deviation =
    Math.hypot(control.xMeters - center.xMeters, control.yMeters - center.yMeters) / 2;
  const distance = distanceToSegment(point, start, end);
  if (distance + deviation <= radius) return true;
  if (distance - deviation > radius) return false;
  if (deviation <= 0.00001) return distance <= radius;
  const first = midpoint(start, control);
  const last = midpoint(control, end);
  const split = midpoint(first, last);
  return (
    intersectsCurve(point, start, first, split, radius) ||
    intersectsCurve(point, split, last, end, radius)
  );
}

function covers(mark: RoboticsFloorMark, point: RoboticsPoint): boolean {
  if (mark.kind === 'area') {
    if (isCourseMark(mark)) {
      if (!mark.zone.ink) return false;
      const [x, y] = courseCoordinates(mark, point);
      return (
        (mark.zone.role === 'checkpoint' ? x * x + y * y : Math.max(Math.abs(x), Math.abs(y))) <=
        1 + 1e-9
      );
    }
    return (
      point.xMeters >= mark.xMeters &&
      point.xMeters <= mark.xMeters + mark.widthMeters &&
      point.yMeters >= mark.yMeters &&
      point.yMeters <= mark.yMeters + mark.heightMeters
    );
  }
  const radius = mark.widthMeters / 2;
  if (mark.kind === 'line') return distanceToSegment(point, mark.start, mark.end) <= radius;
  return intersectsCurve(point, mark.start, mark.control, mark.end, radius);
}

export function ev3FloorColor(field: RoboticsWorldDocument['field']): string {
  const surfaces = { smooth: '#dbdde1', wood: '#e1dfdb', carpet: '#d4d8d8' };
  return field.floorColor ?? surfaces[field.surface ?? 'smooth'];
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function imageFloorColor(field: RoboticsWorldDocument['field'], point: RoboticsPoint) {
  let color = ev3FloorColor(field);
  for (const image of field.visuals ?? []) {
    const probe = image.imageProbe;
    if (image.kind !== 'image' || !image.imageSensing || !probe) continue;
    const dx = point.xMeters - image.xMeters - image.widthMeters / 2,
      dy = point.yMeters - image.yMeters - image.heightMeters / 2;
    const theta = image.rotationRadians ?? 0,
      c = Math.cos(theta),
      s = Math.sin(theta);
    const x = 0.5 + (c * dx + s * dy) / image.widthMeters,
      y = 0.5 + (s * dx - c * dy) / image.heightMeters;
    if (x < 0 || x > 1 || y < 0 || y > 1) continue;
    const offset =
      4 *
      (Math.min(probe.height - 1, Math.floor(y * probe.height)) * probe.width +
        Math.min(probe.width - 1, Math.floor(x * probe.width)));
    let rgb = 0;
    for (let i = 0; i < 4; i++) rgb = rgb * 64 + alphabet.indexOf(probe.rgb[offset + i]!);
    const base = parseInt(color.slice(1), 16),
      opacity = image.imageOpacity ?? 1;
    color =
      '#' +
      [16, 8, 0]
        .map((shift) =>
          Math.round(((base >> shift) & 255) * (1 - opacity) + ((rgb >> shift) & 255) * opacity)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('');
  }
  return color;
}

export function sampleEv3Floor(
  field: RoboticsWorldDocument['field'],
  point: RoboticsPoint & { readonly zMeters?: number },
) {
  if (
    point.xMeters < 0 ||
    point.xMeters > field.widthMeters ||
    point.yMeters < 0 ||
    point.yMeters > field.heightMeters ||
    (field.table === 'circle' &&
      field.widthMeters === field.heightMeters &&
      Math.hypot(point.xMeters - field.widthMeters / 2, point.yMeters - field.heightMeters / 2) >
        field.widthMeters / 2)
  )
    return { kind: 'outside' } as const;
  for (let index = field.floorMarks.length - 1; index >= 0; index--) {
    const mark = field.floorMarks[index]!;
    if (covers(mark, point)) {
      if (mark.surfaceId !== undefined) {
        // The probe may be under a bridge. A plan-view sample sees the top deck.
        const { xMeters: x, yMeters: y } = point;
        const z = point.zMeters ?? terrainHeight(field.obstacles, x, y, Infinity);
        const support = roadSurface(markObstacles(field.obstacles, mark), x, y, Infinity);
        if (support.surfaceId !== mark.surfaceId || Math.abs(z - support.height) > 0.001) continue;
      }
      return { kind: 'mark', color: mark.color, mark } as const;
    }
    if (mark.backingMeters && mark.groupPivot) {
      const dx = point.xMeters - mark.groupPivot.xMeters,
        dy = point.yMeters - mark.groupPivot.yMeters;
      const heading = mark.tileHeadingRadians ?? 0,
        c = Math.cos(heading),
        s = Math.sin(heading);
      if (
        Math.abs(c * dx + s * dy) <= (mark.tileWidthMeters ?? mark.backingMeters) / 2 &&
        Math.abs(c * dy - s * dx) <= (mark.tileDepthMeters ?? mark.backingMeters) / 2
      )
        return { kind: 'floor', color: '#27323d' } as const;
    }
  }
  const color = imageFloorColor(field, point);
  const rgb = parseInt(color.slice(1), 16);
  const dark = 0.299 * (rgb >> 16) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255) < 128;
  if (dark && color !== ev3FloorColor(field)) return { kind: 'mark', color } as const;
  return { kind: 'floor', color } as const;
}
