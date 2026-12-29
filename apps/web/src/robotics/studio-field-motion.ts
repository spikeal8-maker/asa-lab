import { Quaternion } from 'three';
import type { RoboticsWorldState as State } from './world';

type Transform = NonNullable<State['chassis']>;
type Wheel = NonNullable<State['drive']>['left'];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
function heading(a: number, b: number, t: number) {
  return a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
}

function attitude(a: Transform, b: Transform, t: number): Transform {
  const q = new Quaternion(...a.rotation).slerp(new Quaternion(...b.rotation), t);
  return {
    ...b,
    rotation: [q.x, q.y, q.z, q.w],
    centerZMeters: mix(a.centerZMeters, b.centerZMeters, t),
  };
}

// The last packet may contain several new points at 5 mm intervals.
// Trim only this forward segment, never an earlier crossing or a pen stroke.
function visibleTrail(a: State, b: State, pose: State['pose']) {
  const trail = b.trail;
  const dx = b.pose.xMeters - a.pose.xMeters;
  const dy = b.pose.yMeters - a.pose.yMeters;
  if (b.penTrace || (!dx && !dy)) return trail;
  let end = trail.length;
  const last = a.trail.at(-1);
  const maxNew = Math.ceil(Math.hypot(dx, dy) / 0.005);
  while (end > 1 && end > trail.length - maxNew) {
    const p = trail[end - 1]!;
    if (p.xMeters === last?.xMeters && p.yMeters === last.yMeters) break;
    if (p.penStart || (p.xMeters - pose.xMeters) * dx + (p.yMeters - pose.yMeters) * dy <= 0) break;
    end--;
  }
  return end === trail.length ? trail : trail.slice(0, end);
}

// Only the 3D presentation uses these poses. Motor targets, sensors, timing,
// editing and the project always read the confirmed state from the solver.
export function betweenFieldSamples(a: State, b: State, t: number): State {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const position = (p: State['pose'], q: State['pose']) => ({
    xMeters: mix(p.xMeters, q.xMeters, t),
    yMeters: mix(p.yMeters, q.yMeters, t),
    headingRadians: heading(p.headingRadians, q.headingRadians, t),
  });
  const wheel = (p: Wheel, q: Wheel) => ({ ...q, turns: mix(p.turns, q.turns, t) });
  const first = a.drive;
  const drive = b.drive;
  function objects<T extends State['balls'][number] & { readonly elevationMeters?: number }>(
    old: readonly T[],
    next: readonly T[],
  ) {
    return next.map((q, i) => {
      const p = old[i];
      if (!p || p.id !== q.id || p === q) return q;
      return {
        ...q,
        xMeters: mix(p.xMeters, q.xMeters, t),
        yMeters: mix(p.yMeters, q.yMeters, t),
        ...(p.headingRadians !== undefined && q.headingRadians !== undefined
          ? { headingRadians: heading(p.headingRadians, q.headingRadians, t) }
          : {}),
        ...(p.elevationMeters !== undefined || q.elevationMeters !== undefined
          ? { elevationMeters: mix(p.elevationMeters ?? 0, q.elevationMeters ?? 0, t) }
          : {}),
        ...(p.spatial && q.spatial ? { spatial: attitude(p.spatial, q.spatial, t) } : {}),
      };
    });
  }
  const pose = position(a.pose, b.pose);
  return {
    ...b,
    pose,
    trail: visibleTrail(a, b, pose),
    atMicroseconds: Math.round(mix(a.atMicroseconds, b.atMicroseconds, t)),
    ...(a.chassis && b.chassis ? { chassis: attitude(a.chassis, b.chassis, t) } : {}),
    ...(first && drive
      ? {
          drive: {
            ...drive,
            left: wheel(first.left, drive.left),
            right: wheel(first.right, drive.right),
            ...(first.lift && drive.lift
              ? { lift: { ...drive.lift, degrees: mix(first.lift.degrees, drive.lift.degrees, t) } }
              : {}),
            ...(drive.axles
              ? {
                  axles: drive.axles.map((axle, i) => {
                    const previous = first.axles?.[i];
                    return previous
                      ? {
                          ...axle,
                          left: wheel(previous.left, axle.left),
                          right: wheel(previous.right, axle.right),
                        }
                      : axle;
                  }),
                }
              : {}),
          },
        }
      : {}),
    balls: objects(a.balls, b.balls),
    ...(a.bodies && b.bodies ? { bodies: objects(a.bodies, b.bodies) } : {}),
  };
}

// A drive can deliver several physics steps at once. Follow the measured
// delivery interval, with a bounded delay and no prediction past contacts.
export function fieldPlayback() {
  let target: State | undefined, from: State | undefined;
  let received = 0,
    span = 0;
  function sample(now: number) {
    if (!from || !target) return target;
    if (now >= received + span) {
      from = undefined;
      return target;
    }
    return betweenFieldSamples(from, target, (now - received) / span);
  }
  function push(next: State | undefined, now: number, running: boolean) {
    if (running && target && target === next) return;
    const interval = now - received;
    if (
      running &&
      target &&
      next &&
      !next.haltReason &&
      next.atMicroseconds > target.atMicroseconds &&
      next.atMicroseconds - target.atMicroseconds <= 250000 &&
      interval > 0
    ) {
      from = sample(now);
      // A slow worker can spend longer than 650 ms computing just 50 ms
      // of model time. A late packet is not a seek. Bound the visual delay,
      // and use the simulation clock above to detect real discontinuities.
      const period = Math.min(interval, 900);
      span = Math.max(8, span ? (span + period) * 0.5 : period);
    } else {
      from = undefined;
      span = 0;
    }
    received = now;
    target = next;
  }
  return { push, sample, pending: () => !!from };
}
