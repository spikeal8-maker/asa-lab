import { Box3, Group, Matrix4, Mesh, Quaternion, Triangle, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
  createManipulatorConfig,
  createManipulatorModel,
  getAssemblyParts,
  getManipulatorLinks,
  getManipulatorPose,
  MANIPULATOR_PRESETS,
  type ArmConfig,
} from '../studio-arm-model.js';

// Tiny probes touch the actual triangles, including the pierced extrusions.
// A render bounding box would give the wrong answer in every open channel.
function triangles(frame: Group, probe: Box3) {
  const triangle = new Triangle();
  const toPart = frame.matrixWorld.clone().invert();
  let hit = false;
  frame.traverseVisible((mesh) => {
    if (hit || !(mesh instanceof Mesh)) return;
    const transform = toPart.clone().multiply(mesh.matrixWorld);
    const {
      index,
      attributes: { position },
    } = mesh.geometry;
    const vertex = (v: Vector3, i: number) =>
      v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(transform);
    for (let i = 0; i < (index?.count ?? position.count); i += 3) {
      vertex(triangle.a, i);
      vertex(triangle.b, i + 1);
      vertex(triangle.c, i + 2);
      if (triangle.intersectsBox(probe)) {
        hit = true;
        break;
      }
    }
  });
  return hit;
}

function checkGeometry(manipulator: ArmConfig) {
  const robot = { manipulator };
  const model = createManipulatorModel(robot, { decorative: false });
  model.group.updateMatrixWorld(true);
  const links = getManipulatorLinks(robot);
  expect(links.some((link) => link.solids.length > 1)).toBe(true);
  expect(new Set(links.map((link) => link.part)).size).toBe(links.length);
  const contacts = links.flatMap((link) =>
    link.solids.map((solid, index) => {
      const q = new Quaternion().fromArray(link.quaternion);
      const center = new Vector3()
        .fromArray(solid.offset)
        .applyQuaternion(q)
        .add(new Vector3().fromArray(link.center))
        .toArray();
      if (solid.rotation) q.multiply(new Quaternion().fromArray(solid.rotation));
      return {
        id: link.id + ':' + index,
        part: link.part,
        center,
        quaternion: q.toArray(),
        size: solid.size,
        round: solid.round,
      };
    }),
  );
  const specs = getAssemblyParts(robot, getManipulatorPose(robot));
  expect(new Set(contacts.map((c) => c.id)).size).toBe(contacts.length);
  expect(new Set(contacts.map((c) => c.part))).toEqual(new Set(specs.map((s) => s.id)));
  const size = (id: string) =>
    specs.find((s) => s.id === id)!.size.map((m) => m * 1000) as [number, number, number];
  function check(id: string, x: number, y: number, z: number, expected: boolean) {
    const frame = model.parts.get(id)!;
    const probe = new Box3().setFromCenterAndSize(
      new Vector3(x, y, z).multiplyScalar(0.001),
      new Vector3().setScalar(0.002),
    );
    const label = manipulator.profile + ' ' + id + ' @ ' + [x, y, z].join(',') + ' mm';
    expect(triangles(frame, probe), 'triangles ' + label).toBe(expected);
    // Test the *solid* interior as well as the surface of each primitive.
    // Contacts have these frames' axes, with quarter turns for cross pins.
    const touched = contacts.some((part) => {
      if (part.part !== id) return false;
      const inverse = new Matrix4()
        .compose(
          new Vector3().fromArray(part.center),
          new Quaternion().fromArray(part.quaternion),
          new Vector3(1, 1, 1),
        )
        .invert()
        .multiply(frame.matrixWorld);
      const local = probe.clone().applyMatrix4(inverse);
      const half = new Vector3().fromArray(part.size).multiplyScalar(0.5);
      if (!local.intersectsBox(new Box3(half.clone().negate(), half))) return false;
      const p = local.clampPoint(new Vector3(), new Vector3());
      return !part.round || Math.hypot(p.x, p.z) <= half.x;
    });
    expect(touched, 'contact ' + label).toBe(expected);
  }
  return { check, size, contacts };
}

describe.each(MANIPULATOR_PRESETS)('Rigid contacts on $id', ({ id }) => {
  const arm = createManipulatorConfig(id);
  const angles = arm.kind === 'parallel' ? [33, 57, -12, 34] : [-31, 54, 23, 36, 25];
  it('keeps the fork channels, cheek holes and drive clear at nonzero joint angles', () => {
    const { check, size } = checkGeometry({
      ...arm,
      angles,
      sensors: { distance: true, color: true },
    });
    const [width, , depth] = size('arm-base');
    check('arm-base', 0, 0, depth / 2 + 5, false);
    check('arm-base', width / 2 - 13, 0, depth / 2, true);
    check('arm-base', width / 2, 0, depth / 2, false);
    for (const name of ['arm-upper', 'arm-fore']) {
      const [w, h] = size(name);
      const end = (h - 16) / 2;
      check(name, 0, 0, 0, false);
      for (const s of [-1, 1]) {
        check(name, (s * w) / 2, 0, 0, false);
        check(name, (s * w) / 2, 0, 9, true);
        check(name, (s * w) / 2, end - 20, 10, false);
        check(name, (s * w) / 2, end - 20, 0, true);
        check(name, (s * w) / 2, end, 7, true);
        check(name, 0, s * (end - 40), -12, true);
      }
    }
    check('arm-tool', 34, 11, 0, false);
    check('arm-tool', 39, -15, 10, true);
    check('arm-tool', 0, 0, 21, true);
    check('arm-finger-left', 4, -15, 0, true);
    check('arm-finger-right', -4, -15, 0, true);
    for (const sensor of ['arm-sensor-distance', 'arm-sensor-color']) {
      check(sensor, 0, -6, 0, true);
      check(sensor, 9, 5, 0, true);
      check(sensor, 9, -4, 0, false);
    }
    const [axisWidth] = size('arm-axis-elbow');
    check('arm-axis-elbow', axisWidth / 2, 0, 0, true);
    check('arm-axis-elbow', axisWidth / 2, 4, 4, false);
    if (arm.kind === 'parallel') {
      check('arm-parallel-upper-left', 3, 0, 0, true);
      check('arm-parallel-fore-right', 5, 0, 0, false);
      check('arm-coupler-base-1', 4, 0, 0, true);
    } else {
      check('arm-wrist-roll', 17, 0, 0, true);
      check('arm-wrist-roll', 15, 0, 15, false);
      check('arm-wrist-yoke-right', 2, 0, 0, true);
      check('arm-wrist-roll-belt', 5, 0, 0, false);
      for (const side of [-1, 1]) check('arm-wrist-roll-belt', 6, 0, side * 12, true);
    }
  });
  it('replaces tool bodies without retaining stale guide rails or disabled sensors', () => {
    const seen = new Set<string>();
    for (const tool of ['gripper', 'pen', 'suction'] as const) {
      const { check, contacts } = checkGeometry({ ...arm, angles, tool });
      expect(contacts.some((c) => c.part.startsWith('arm-sensor-'))).toBe(false);
      for (const c of contacts.filter((c) => c.part === 'arm-tool')) {
        expect(seen.has(c.id)).toBe(false);
        seen.add(c.id);
      }
      check('arm-tool', 38, -15, 10, tool === 'gripper');
      if (tool === 'pen') {
        check('arm-tool', 0, 0, -12, false);
        check('arm-tool', 0, 0, 16, true);
        check('arm-pen-tip', 0, -4, 0, true);
      }
      if (tool === 'suction') {
        check('arm-tool', 0, 0, -16, true);
        check('arm-suction-cup', 8, -6, 0, true);
      }
    }
  });
});
