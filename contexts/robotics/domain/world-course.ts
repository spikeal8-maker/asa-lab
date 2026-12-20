import {
  isCourseMark,
  type RoboticsWorldDocument,
  type RoboticsPoint,
  type RoboticsCourseMark,
} from './world-document.js';
import { chassisFrameHeight } from './studio-dynamics.js';

export interface CourseProgress {
  readonly passed: readonly string[];
  readonly total: number;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly inside: readonly string[];
  readonly next?: number;
  readonly rejected?: 'direction' | 'order' | 'early';
}
type Field = RoboticsWorldDocument['field'];
const cache = new WeakMap<Field, ReturnType<typeof compile>>();
function compile(field: Field) {
  const zones = field.floorMarks.filter(isCourseMark);
  const gates = zones
    .filter((m) => m.zone.role === 'checkpoint')
    .sort((a, b) => a.zone.sequence - b.zone.sequence);
  return { zones, gates, finish: zones.some((m) => m.zone.role === 'finish') };
}
function read(field: Field) {
  const known = cache.get(field);
  if (known) return known;
  const course = compile(field);
  cache.set(field, course);
  return course;
}
function local(p: RoboticsPoint, m: RoboticsCourseMark) {
  return [
    (2 * (p.xMeters - m.xMeters)) / m.widthMeters - 1,
    (2 * (p.yMeters - m.yMeters)) / m.heightMeters - 1,
  ] as const;
}
function inside(p: RoboticsPoint, m: RoboticsCourseMark, z: number) {
  const [x, y] = local(p, m);
  return (
    Math.abs(z - m.zone.level) <= 0.055 &&
    (m.zone.role === 'checkpoint' ? x * x + y * y : Math.max(Math.abs(x), Math.abs(y))) <= 1 + 1e-9
  );
}
// Intersect the whole physics step. A fast pass may start and end outside a narrow gate.
function entry(a: RoboticsPoint, b: RoboticsPoint, m: RoboticsCourseMark, z: number, dz: number) {
  const [x, y] = local(a, m),
    [u, v] = local(b, m);
  let lo = 0,
    hi = 1;
  function slab(start: number, travel: number) {
    if (Math.abs(travel) < 1e-12) return Math.abs(start) <= 1;
    const t0 = (-1 - start) / travel,
      t1 = (1 - start) / travel;
    lo = Math.max(lo, Math.min(t0, t1));
    hi = Math.min(hi, Math.max(t0, t1));
    return lo <= hi;
  }
  if (!slab((z - m.zone.level) / 0.055, dz / 0.055)) return;
  if (m.zone.role !== 'checkpoint') return slab(x, u - x) && slab(y, v - y) ? lo : undefined;
  const dx = u - x,
    dy = v - y,
    k = dx * dx + dy * dy,
    dot = x * dx + y * dy;
  const delta = dot * dot - k * (x * x + y * y - 1);
  if (k < 1e-18 || delta < 0) return;
  const root = Math.sqrt(delta);
  lo = Math.max(lo, (-dot - root) / k);
  return lo <= Math.min(hi, (-dot + root) / k) ? lo : undefined;
}
export function initialCourse(world: RoboticsWorldDocument): { course?: CourseProgress } {
  const { zones, gates } = read(world.field);
  if (!zones.length) return {};
  const insideStart = zones.filter((m) => inside(world.initialPose, m, 0));
  const startedAt =
    insideStart.some((m) => m.zone.role === 'start') || !zones.some((m) => m.zone.role === 'start')
      ? 0
      : null;
  return {
    course: {
      passed: [],
      inside: insideStart.map((m) => m.id),
      total: gates.length,
      startedAt,
      finishedAt: null,
      ...(gates[0] ? { next: gates[0].zone.sequence } : {}),
    },
  };
}
export function crossCourse(
  world: RoboticsWorldDocument,
  current: CourseProgress,
  a: RoboticsPoint,
  b: RoboticsPoint,
  start: number,
  end: number,
  beforeZ?: number,
  afterZ?: number,
): CourseProgress {
  const dx = b.xMeters - a.xMeters,
    dy = b.yMeters - a.yMeters;
  if (current.finishedAt !== null || Math.hypot(dx, dy) < 1e-10) return current;
  const { zones, gates, finish } = read(world.field);
  const offset = chassisFrameHeight(world.robot.wheelRadiusMeters);
  const h = (beforeZ ?? offset) - offset,
    dz = (afterZ ?? offset) - offset - h;
  const entered: { m: RoboticsCourseMark; t: number }[] = [],
    now: string[] = [];
  for (const m of zones) {
    if (inside(b, m, h + dz)) now.push(m.id);
    if (current.inside.includes(m.id)) continue;
    const t = entry(a, b, m, h, dz);
    if (t !== undefined) entered.push({ m, t });
  }
  if (!entered.length && now.length === current.inside.length) return current;
  let { startedAt, rejected } = current;
  let finishedAt: number | null = null;
  const passed = [...current.passed];
  for (const { m, t } of entered.sort((i, j) => i.t - j.t)) {
    if (finishedAt !== null) break;
    const zone = m.zone;
    const time = Math.round(start + (end - start) * t);
    if (
      zone.direction !== undefined &&
      Math.cos(Math.atan2(dy, dx) - (zone.direction * Math.PI) / 180) <
        Math.cos((zone.tolerance * Math.PI) / 180) - 1e-10
    ) {
      rejected = 'direction';
      continue;
    }
    if (zone.role === 'start') {
      startedAt ??= time;
      rejected = undefined;
      continue;
    }
    if (startedAt === null) {
      rejected = 'early';
      continue;
    }
    if (zone.role === 'finish') {
      if (passed.length !== gates.length) {
        rejected = 'early';
        continue;
      }
      finishedAt = time;
      rejected = undefined;
      break;
    }
    if (passed.includes(m.id)) continue;
    if (world.field.checkpointOrder !== false && gates[passed.length]?.id !== m.id) {
      rejected = 'order';
      continue;
    }
    passed.push(m.id);
    rejected = undefined;
    if (!finish && passed.length === gates.length) finishedAt = time;
  }
  const next = gates.find((m) => !passed.includes(m.id));
  return {
    inside: now,
    passed,
    total: gates.length,
    startedAt,
    finishedAt,
    ...(next ? { next: next.zone.sequence } : {}),
    ...(rejected ? { rejected } : {}),
  };
}
