import { MathUtils, Mesh, type Group, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { RoboticsFieldGeometry } from './RobotField';
import type { RoboticsWorldState } from './world';
import modelUrl from './assets/studio-tt.glb?url';

type Robot = RoboticsFieldGeometry['robot'];
interface Instance {
  model?: Object3D;
  wheels?: readonly [Object3D, Object3D];
  stamp: number | undefined;
  rpm: [number, number];
  angle: [number, number];
}
const instances = new WeakMap<Group, Instance>();
const loader = new GLTFLoader();
let template: Promise<Object3D> | undefined;
let users = 0;

// Measurements from the source preset in metres, in the Lab coordinate system.
const source = { length: 0.2, width: 0.14811076, radius: 0.0325, wheelWidth: 0.026 };

function fitAssembly(model: Object3D, robot: Robot) {
  const parts = model.getObjectByName('StudioTT');
  if (!parts) throw new Error('Missing Studio TT assembly');
  const sx = robot.bodyLengthMeters / source.length;
  const sy = robot.bodyWidthMeters / source.width;
  const sz = robot.wheelRadiusMeters / source.radius;
  const wheelWidth = robot.wheelWidthMeters / source.wheelWidth;
  for (const part of parts.children) {
    if (part.name.startsWith('wheelLeft') || part.name.startsWith('wheelRight')) {
      // The Lab drive axle is the origin of the planar body. The encoder reader
      // shares the axle mount but stays still while the wheel and disk turn.
      const side = part.name.startsWith('wheelLeft') ? 1 : -1;
      part.position.set(0, (side * robot.wheelTrackMeters) / 2, robot.wheelRadiusMeters);
      part.scale.set(sz, wheelWidth, sz);
    } else {
      part.position.set(part.position.x * sx, part.position.y * sy, part.position.z * sz);
      part.scale.set(sx, sy, sz);
      if (part.name === 'sensor') {
        part.position.x = robot.sensorForwardMeters;
        part.position.y = robot.sensorLateralMeters;
        part.rotation.z = robot.sensorHeadingRadians;
      }
    }
  }
  const left = parts.getObjectByName('wheelLeft');
  const right = parts.getObjectByName('wheelRight');
  if (!left || !right) throw new Error('Missing Studio TT wheel');
  return [left, right] as const;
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
      local.wheels = fitAssembly(model, robot);
      local.model = model;
      local.wheels.forEach((wheel, i) => {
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
  local.wheels?.forEach((wheel, i) => {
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
