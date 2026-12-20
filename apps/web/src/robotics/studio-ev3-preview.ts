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
    if (mark.zone) {
      if (!mark.zone.ink) return false;
      if (mark.zone.role === 'checkpoint')
        return (
          Math.hypot(
            (2 * (point.xMeters - mark.xMeters)) / mark.widthMeters - 1,
            (2 * (point.yMeters - mark.yMeters)) / mark.heightMeters - 1,
          ) <= 1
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

export function sampleEv3Floor(field: RoboticsWorldDocument['field'], point: RoboticsPoint) {
  if (
    point.xMeters < 0 ||
    point.xMeters > field.widthMeters ||
    point.yMeters < 0 ||
    point.yMeters > field.heightMeters
  )
    return { kind: 'outside' } as const;
  for (let index = field.floorMarks.length - 1; index >= 0; index--) {
    const mark = field.floorMarks[index]!;
    if (covers(mark, point)) return { kind: 'mark', color: mark.color, mark } as const;
    if (
      mark.backingMeters &&
      mark.groupPivot &&
      Math.abs(point.xMeters - mark.groupPivot.xMeters) <= mark.backingMeters / 2 &&
      Math.abs(point.yMeters - mark.groupPivot.yMeters) <= mark.backingMeters / 2
    )
      return { kind: 'floor', color: '#27323d' } as const;
  }
  return { kind: 'floor', color: ev3FloorColor(field) } as const;
}
