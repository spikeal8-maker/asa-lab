import { warehouseParts, liftTravel, openGap } from '@asa-lab/robotics/document';
import type { DriveAssembly, MassElement } from '@asa-lab/robotics/runtime';
import { Group, Mesh, BoxGeometry, MeshStandardMaterial, Vector3, type Object3D } from 'three';

export function withWarehouseLift(build: DriveAssembly): DriveAssembly {
  let mass = build.mass;
  const center = { ...build.center },
    elements = [...build.elements];
  for (const part of warehouseParts(
    build.model,
    build.elements.some((p) => p.slot === 'topPlate'),
  )) {
    mass += part.mass;
    const { x, y, length, width, height } = part;
    const item: MassElement = {
      slot: 'gripper-' + part.name,
      x,
      y,
      z: part.z + (part.moving ? liftTravel(105) : 0),
      length,
      width,
      height,
      mass: part.mass,
      yaw: 0,
      ...(part.moving ? {} : { surface: 'box' as const }),
    };
    elements.push(item);
    for (const axis of ['x', 'y', 'z'] as const)
      center[axis] += ((item[axis] - center[axis]) * item.mass) / mass;
  }
  return { ...build, liftKit: 'gripper', center, mass, elements };
}

export function attachWarehouseLift(
  model: DriveAssembly['model'],
  root: Group,
  parts: Map<string, Group>,
) {
  const left = parts.get('wheelLeft')?.getObjectByName('spin');
  const right = parts.get('wheelRight')?.getObjectByName('spin');
  if (!left || !right || !parts.has('chassis')) return;
  const module = new Group(),
    moving = new Group();
  module.name = 'warehouse-lift';
  moving.name = 'carriage';
  module.add(moving);
  const origin = left
    .getWorldPosition(new Vector3())
    .lerp(right.getWorldPosition(new Vector3()), 0.5);
  root.worldToLocal(origin);
  origin.y = 0;
  module.position.copy(origin);
  module.userData = {
    slot: module.name,
    base: origin,
    explode: new Vector3(0, 0.04, -0.095),
    minimumLocalY: 0,
  };
  for (const part of warehouseParts(model, parts.has('topPlate'))) {
    const mesh = new Mesh(
      new BoxGeometry(part.width, part.height, part.length),
      new MeshStandardMaterial({ color: part.colour, metalness: 0.3, roughness: 0.48 }),
    );
    mesh.name = part.name;
    mesh.position.set(-part.y, part.z, -part.x);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.jaw = part.side;
    (part.moving ? moving : module).add(mesh);
  }
  root.add(module);
  parts.set(module.name, module);
  poseWarehouseLift(module);
}

export function poseWarehouseLift(root: Object3D, angle = 105, gap = openGap) {
  const moving = root.getObjectByName('carriage');
  if (!moving) return;
  moving.position.y = liftTravel(angle);
  for (const mesh of moving.children)
    if (mesh.userData.jaw) mesh.position.x = -mesh.userData.jaw * (gap / 2 + 0.005);
}
