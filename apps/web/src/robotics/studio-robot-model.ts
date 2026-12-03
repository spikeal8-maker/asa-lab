import { MathUtils, Mesh, Vector3, type Group, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { RoboticsFieldGeometry } from './RobotField';
import type { RoboticsWorldState } from './world';
import modelUrl from './assets/studio-tt.glb?url';

type Robot = RoboticsFieldGeometry['robot'];
interface Instance {
  model?: Object3D;
  fit?: ReturnType<typeof fitAssembly>;
  stamp: number | undefined;
  rpm: [number, number];
  angle: [number, number];
}
const instances = new WeakMap<Group, Instance>();
const loader = new GLTFLoader();
let template: Promise<Object3D> | undefined;
let users = 0;

// The wheel GLB includes the inboard encoder disk. Its full bounds are wider
// than the tyre; these are the tyre dimensions of the Studio TT preset.
const tyre = { radius: 0.0325, width: 0.026 };

function requiredPart(parts: Object3D, name: string): Mesh {
  const part = parts.getObjectByName(name);
  if (!(part instanceof Mesh)) throw new Error('Missing Studio TT part: ' + name);
  return part;
}

// Keep the document's exact decimal for a scale/measure round trip that differs
// only by floating-point rounding. A genuine discrepancy stays measurable.
function measuredLength(length: number, requested: number) {
  return Math.abs(length - requested) <= Number.EPSILON * requested ? requested : length;
}

function fitAssembly(model: Object3D, robot: Robot) {
  const parts = model.getObjectByName('StudioTT');
  if (!parts) throw new Error('Missing Studio TT assembly');
  const deck = requiredPart(parts, 'chassis');
  if (!deck.geometry.boundingBox) deck.geometry.computeBoundingBox();
  const size = deck.geometry.boundingBox!.getSize(new Vector3());
  const sx = robot.bodyLengthMeters / size.x;
  const sy = robot.bodyWidthMeters / size.y;
  const sz = robot.wheelRadiusMeters / tyre.radius;
  const tyreScale = robot.wheelWidthMeters / tyre.width;
  const sensor = requiredPart(parts, 'sensor');
  function driveParts(side: 'Left' | 'Right') {
    const wheel = requiredPart(model, 'wheel' + side);
    const motor = requiredPart(model, 'motor' + side);
    const encoder = requiredPart(model, 'wheel' + side + 'EncoderMount');
    return {
      wheel,
      motor,
      encoder,
      side: side === 'Left' ? 1 : -1,
      // Distance from the inner tyre face to the pivot of the source gearmotor.
      inset: Math.abs(wheel.position.y - motor.position.y) - tyre.width / 2,
    };
  }
  const drives = [driveParts('Left'), driveParts('Right')] as const;
  // In Studio the origin is the centre of the chassis. Lab places the origin
  // on the drive axle. Translate every CAD part in that same coordinate frame.
  const axleX = drives[0].wheel.position.x;
  for (const part of parts.children) {
    part.position.set((part.position.x - axleX) * sx, part.position.y * sy, part.position.z * sz);
    part.scale.set(sx, sy, sz);
  }
  for (const { wheel, motor, encoder, side, inset } of drives) {
    const wheelY = (side * robot.wheelTrackMeters) / 2;
    wheel.position.y = wheelY;
    wheel.scale.set(sz, tyreScale, sz);
    encoder.position.y = wheelY;
    encoder.scale.copy(wheel.scale);
    motor.position.y = wheelY - side * (robot.wheelWidthMeters / 2 + inset * sy);
  }
  sensor.position.x = robot.sensorForwardMeters;
  sensor.position.y = robot.sensorLateralMeters;
  sensor.rotation.z = robot.sensorHeadingRadians;

  const left = drives[0].wheel;
  const right = drives[1].wheel;
  return {
    wheels: [left, right] as const,
    // Sample the fitted visible meshes in robot-local metres, before wheel
    // animation. Rotation around the local Y axis never moves these pivots.
    axles: drives.map(({ motor, wheel, encoder }) => ({
      motor: motor.position.toArray(),
      wheel: wheel.position.toArray(),
      encoder: encoder.position.toArray(),
    })),
    geometry: {
      bodyLengthMeters: measuredLength(size.x * deck.scale.x, robot.bodyLengthMeters),
      bodyWidthMeters: measuredLength(size.y * deck.scale.y, robot.bodyWidthMeters),
      wheelRadiusMeters: measuredLength(left.position.z, robot.wheelRadiusMeters),
      wheelWidthMeters: measuredLength(tyre.width * left.scale.y, robot.wheelWidthMeters),
      wheelTrackMeters: left.position.y - right.position.y,
      sensorForwardMeters: sensor.position.x,
      sensorLateralMeters: sensor.position.y,
      sensorHeadingRadians: sensor.rotation.z,
    },
  };
}

export function readStudioRobotFit(group: Group) {
  return instances.get(group)?.fit;
}

function release(sourceModel: Object3D) {
  const geometries = new Set<Mesh['geometry']>();
  const materials = new Set<Exclude<Mesh['material'], unknown[]>>();
  sourceModel.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    geometries.add(node.geometry);
    for (const material of Array.isArray(node.material) ? node.material : [node.material])
      materials.add(material);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

/** Both the field and observation scenes instance the same indexed Studio CAD.
 * The parametric Lab model remains usable while the asset is loading. */
export function attachStudioRobotModel(group: Group, robot: Robot, invalidate: () => void): void {
  if (typeof WebGL2RenderingContext === 'undefined') return;
  const local: Instance = { stamp: undefined, rpm: [0, 0], angle: [0, 0] };
  instances.set(group, local);
  users += 1;
  const fallback = [...group.children];
  if (!template) {
    const pending = loader.loadAsync(modelUrl).then((gltf) => gltf.scene);
    template = pending;
    void pending.catch(() => {
      if (template === pending) template = undefined;
    });
  }
  void template
    .then((sourceModel) => {
      if (instances.get(group) !== local) return;
      const model = sourceModel.clone(true);
      local.fit = fitAssembly(model, robot);
      local.model = model;
      local.fit.wheels.forEach((wheel, i) => {
        wheel.rotation.y = local.angle[i]!;
      });
      for (const child of fallback) child.visible = false;
      group.add(model);
      group.userData.studioCad = 'ready';
      invalidate();
    })
    .catch(() => {
      if (instances.get(group) !== local) return;
      group.userData.studioCad = 'fallback';
      invalidate();
    });
}

export function updateStudioRobotWheels(group: Group, state?: RoboticsWorldState): void {
  const local = instances.get(group);
  if (!local) return;
  const time = state?.atMicroseconds ?? 0;
  const next = [state?.leftRpm ?? 0, state?.rightRpm ?? 0] as const;
  if (time === 0 || (local.stamp !== undefined && time < local.stamp)) local.angle = [0, 0];
  else if (local.stamp !== undefined) {
    const seconds = (time - local.stamp) / 1_000_000;
    for (const side of [0, 1] as const) {
      const radians = MathUtils.degToRad((local.rpm[side] + next[side]) * 3 * seconds);
      local.angle[side] = (local.angle[side] + radians) % (2 * Math.PI);
    }
  }
  local.stamp = time;
  local.rpm = [...next];
  local.fit?.wheels.forEach((wheel, i) => {
    wheel.rotation.y = local.angle[i]!;
  });
}

/** Detach instanced resources before the enclosing scene disposes its own meshes. */
export function disposeStudioRobotModel(group: Group): void {
  const local = instances.get(group);
  if (!local) return;
  local.model?.removeFromParent();
  instances.delete(group);
  if (--users === 0 && template) {
    const retired = template;
    template = undefined;
    void retired.then(release).catch(() => {});
  }
}
