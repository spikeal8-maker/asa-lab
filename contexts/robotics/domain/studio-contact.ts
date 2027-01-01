import {
  Body,
  Box,
  Cylinder,
  PointToPointConstraint,
  Quaternion,
  Vec3,
  type World,
} from 'cannon-es';
import { FORK_GROUP } from './studio-chassis.js';

export const PAD_GROUP = 4;
const zAxis = new Vec3(0, 0, 1);
const yaw = (a: number) => new Quaternion().setFromAxisAngle(zAxis, a);

export interface ArmTarget {
  id: string;
  x: number;
  y: number;
  z: number;
  angle: number;
  /** World orientation of the tool. Older planar targets provide yaw only. */
  rotation?: readonly [number, number, number, number];
  force: number;
  contact: {
    x: number;
    y: number;
    z: number;
    axis: number;
    span: number;
    cup: boolean;
    points?: readonly (readonly [number, number, number])[];
    /** Combined shear stiffness of the contact patches in N/m. */
    stiffness?: number;
  };
}
export interface ArmPart {
  id: string;
  solids: readonly {
    size: readonly [number, number, number];
    offset: readonly [number, number, number];
    rotation?: readonly [number, number, number, number];
    round: boolean;
  }[];
  center: readonly [number, number, number];
  rotation: readonly [number, number, number, number];
  pad: boolean;
}

// The patches are material points of the load. A couple at separated
// patches rotates it through impulses. Do not prescribe its angular speed.
export function grip(
  engine: World,
  parent: Body,
  body: Body,
  points: Vec3[],
  group: number,
  stiffness?: number,
) {
  // Parallel contact patches share one spring. In Cannon's SPOOK equations
  // damping/stiffness = relaxation * dt. Keep that time constant unchanged
  // when the solver subdivides a step or switches accuracy.
  const patchRate = stiffness ? stiffness / points.length : 1e7;
  const dampingTime = stiffness ? 2 * Math.sqrt(body.mass / stiffness) : 0;
  const masks = body.shapes.map((s) => s.collisionFilterMask);
  const sleep = body.allowSleep;
  body.allowSleep = false;
  body.wakeUp();
  for (const s of body.shapes) s.collisionFilterMask &= ~group;
  let budget = 0;
  const links = points.map((point) => {
    const link = new PointToPointConstraint(
      parent,
      parent.pointToLocalFrame(point),
      body,
      body.pointToLocalFrame(point),
    );
    engine.addConstraint(link);
    return link;
  });
  return {
    translate(offset: Vec3) {
      for (const link of links) link.pivotA.vadd(offset, link.pivotA);
    },
    separated() {
      return links.some(
        (link) =>
          parent.pointToWorldFrame(link.pivotA).distanceTo(body.pointToWorldFrame(link.pivotB)) >
          0.014,
      );
    },
    limit(force: number, dt: number) {
      // The GS solver integrates impulse. Share one tool budget across all
      // patches, including when solver substeps change during a fall.
      const max = (force * dt) / links.length;
      budget = max;
      for (const link of links)
        for (const row of link.equations) {
          row.setSpookParams(patchRate, dampingTime ? dampingTime / dt : 1, dt);
          row.minForce = -max;
          row.maxForce = max;
        }
    },
    project(dt: number) {
      // Cannon constrains X, Y and Z independently. Project each contact
      // impulse onto its force sphere before velocities are integrated.
      // Apply the equal and opposite correction at the two actual pivots,
      // so asymmetric loads can still twist the object out of the grip.
      for (const link of links) {
        const impulse = new Vec3(
          link.equationX.multiplier * dt,
          link.equationY.multiplier * dt,
          link.equationZ.multiplier * dt,
        );
        const n = impulse.length();
        if (n <= budget + 1e-12) continue;
        const scale = budget / n;
        const correction = impulse.scale(scale - 1);
        body.applyImpulse(correction, body.quaternion.vmult(link.pivotB));
        parent.applyImpulse(correction.negate(), parent.quaternion.vmult(link.pivotA));
        for (const row of link.equations) row.multiplier *= scale;
      }
    },
    release() {
      body.allowSleep = sleep;
      body.wakeUp();
      body.shapes.forEach((s, i) => (s.collisionFilterMask = masks[i]!));
      for (const link of links) engine.removeConstraint(link);
    },
  };
}
export function forkGrip(
  engine: World,
  parent: Body,
  body: Body,
  patches: readonly import('./studio-fork.js').ForkPatch[],
  axle: Vec3,
  halfZ: number,
) {
  const points = [];
  for (const patch of patches)
    for (const z of [patch.low, patch.high]) {
      const p = new Vec3(axle.x + patch.x, axle.y + patch.y, axle.z + z - halfZ);
      points.push(parent.pointToWorldFrame(p));
    }
  return grip(engine, parent, body, points, FORK_GROUP);
}

function move(body: Body, position: Vec3, q: Quaternion, dt: number) {
  position.vsub(body.position, body.velocity);
  body.velocity.scale(1 / dt, body.velocity);
  const delta = q.mult(body.quaternion.conjugate());
  const angle = 2 * Math.acos(Math.min(1, Math.abs(delta.w)));
  body.angularVelocity.set(delta.x, delta.y, delta.z);
  body.angularVelocity.normalize();
  body.angularVelocity.scale(((delta.w < 0 ? -1 : 1) * angle) / dt, body.angularVelocity);
  // Stationary kinematic bodies also need a current broadphase envelope.
  body.aabbNeedsUpdate = true;
  return body.velocity.length() + body.angularVelocity.length() * body.boundingRadius;
}

export function armMechanism(engine: World, objects: Map<string, Body>) {
  const parts = new Map<string, Body>();
  const names = new Map<Body, string>();
  let previous: readonly ArmPart[] | undefined;
  let ordered: Body[] = [];
  const contacts: { part: string; point: number[]; force: number[] }[] = [];
  let held: { body: Body; patch: ReturnType<typeof grip>; relative: Quaternion } | undefined;
  const tool = new Body({ type: Body.KINEMATIC, allowSleep: false, collisionFilterMask: 0 });
  engine.addBody(tool);
  return {
    follow(hand: ArmTarget | undefined, geometry: readonly ArmPart[], dt: number) {
      contacts.length = 0;
      let speed = 0;
      // Reusing an unchanged pose still requires cancelling the velocity
      // from the previous sweep and correcting any integration error.
      if (previous !== geometry) {
        ordered = [];
        const active = new Set(geometry.map((p) => p.id));
        for (const [id, b] of parts)
          if (!active.has(id)) {
            names.delete(b);
            engine.removeBody(b);
            parts.delete(id);
          }
        for (const p of geometry) {
          let part = parts.get(p.id);
          if (!part) {
            part = new Body({
              type: Body.KINEMATIC,
              allowSleep: false,
              collisionFilterGroup: 8,
              collisionFilterMask: 1,
              position: new Vec3(...p.center),
              quaternion: new Quaternion(...p.rotation),
            });
            for (const solid of p.solids) {
              const [x, y, z] = solid.size;
              const shape = solid.round
                ? new Cylinder(x / 2, x / 2, y, 20)
                : new Box(new Vec3(x / 2, y / 2, z / 2));
              if (p.pad) shape.collisionFilterGroup = PAD_GROUP;
              part.addShape(
                shape,
                new Vec3(...solid.offset),
                solid.rotation ? new Quaternion(...solid.rotation) : undefined,
              );
            }
            engine.addBody(part);
            parts.set(p.id, part);
            names.set(part, p.id);
          }
          ordered.push(part);
        }
        previous = geometry;
      }
      for (let i = 0; i < geometry.length; i++) {
        const p = geometry[i]!;
        speed = Math.max(
          speed,
          move(ordered[i]!, new Vec3(...p.center), new Quaternion(...p.rotation), dt),
        );
      }
      const body = hand ? objects.get(hand.id) : undefined;
      if (held && held.body !== body) {
        held.patch.release();
        held = undefined;
      }
      if (!hand || !body || body.mass === 0) return speed;
      const rotation = hand.rotation ? new Quaternion(...hand.rotation) : yaw(hand.angle);
      if (!held) {
        tool.position.copy(body.position);
        tool.quaternion.copy(body.quaternion);
        const c = hand.contact;
        const center = new Vec3(c.x, c.y, c.z);
        const points = c.points?.length
          ? c.points.map((point) => new Vec3(...point))
          : c.cup
            ? [0, 1, 2].map((i) => center.vadd(yaw((i * 2 * Math.PI) / 3).vmult(new Vec3(0.006))))
            : [-1, 1].flatMap((side) =>
                [-1, 1].map((edge) =>
                  center.vadd(yaw(c.axis).vmult(new Vec3((side * c.span) / 2, edge * 0.006))),
                ),
              );
        // Preserve the part's local orientation at pickup. Only the tool
        // follows the target. Forces at the patches turn the actual load.
        const relative = rotation.conjugate().mult(body.quaternion);
        held = { body, patch: grip(engine, tool, body, points, PAD_GROUP, c.stiffness), relative };
      }
      return Math.max(
        speed,
        move(tool, new Vec3(hand.x, hand.y, hand.z), rotation.mult(held.relative), dt),
      );
    },
    // Accumulate normal reactions on the actual link over a fixed tick.
    // The GS multipliers already have force units. Hand constraints on a
    // carried object are accounted for separately as payload inertia.
    reactions: () => contacts,
    sample(weight: number) {
      for (const c of engine.contacts) {
        if (!c.enabled || c.multiplier <= 0) continue;
        const first = names.has(c.bi);
        const link = first ? c.bi : c.bj;
        const part = names.get(link);
        if (!part || held?.body === (first ? c.bj : c.bi)) continue;
        const p = link.position.vadd(first ? c.ri : c.rj);
        const force = c.ni.scale((first ? -1 : 1) * c.multiplier * weight);
        contacts.push({ part, point: p.toArray(), force: force.toArray() });
      }
    },
    releaseIfSeparated() {
      if (!held?.patch.separated()) return false;
      held.patch.release();
      held = undefined;
      return true;
    },
    project(dt: number) {
      held?.patch.project(dt);
    },
    limit(force: number, dt: number) {
      held?.patch.limit(force, dt);
    },
  };
}
