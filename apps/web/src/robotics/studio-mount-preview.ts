import * as THREE from 'three';
import { attachFittings, type Fitting } from './studio-fittings';
import type { FittingMount } from './studio-fitting-mounts';
import { disposeStudioModel } from './studio-model-resources';

type Rover = { parts: ReadonlyMap<string, THREE.Group> };
export type ProjectMount = (index: number, left: number, top: number, visible: boolean) => void;

// Draw inside the existing viewport frame. A preview never becomes a pickable
// assembly part or participates in fitting the camera to the robot.
export function mountPreview(
  mounts: readonly FittingMount[],
  item: Fitting | undefined,
  project: ProjectMount,
) {
  const point = new THREE.Vector3();
  let owner: Rover | undefined;
  let ghost: THREE.Group | undefined;
  let hidden: THREE.Group | undefined;
  let deck = NaN;
  function dispose() {
    if (ghost) {
      ghost.removeFromParent();
      disposeStudioModel(ghost);
      ghost = undefined;
    }
    if (hidden) hidden.visible = true;
    hidden = undefined;
    owner = undefined;
    deck = NaN;
  }
  return {
    dispose,
    draw(rover: Rover | undefined, camera: THREE.Camera, scene: THREE.Scene) {
      if (owner !== rover) {
        dispose();
        owner = rover;
        const chassis = rover?.parts.get('chassis');
        if (chassis) {
          deck = new THREE.Box3().setFromObject(chassis).max.y;
          if (item && Number.isFinite(deck)) {
            ghost = new THREE.Group();
            attachFittings(ghost, new Map([['chassis', chassis]]), [item]);
            ghost.traverse((node) => {
              if (!(node instanceof THREE.Mesh)) return;
              node.renderOrder = 65;
              node.castShadow = node.receiveShadow = false;
              Object.assign(node.material, {
                depthTest: false,
                depthWrite: false,
                transparent: true,
                opacity: 0.85,
                metalness: 0,
              });
              node.material.color.setHex(0x10bea2);
            });
            const original = rover?.parts.get(item.id);
            if (original?.visible) {
              hidden = original;
              original.visible = false;
            }
            scene.add(ghost);
          }
        }
      }
      camera.updateMatrixWorld();
      mounts.forEach(({ x, z }, i) => {
        if (!Number.isFinite(deck)) return project(i, 0, 0, false);
        point.set(x / 1000, deck, z / 1000).project(camera);
        const visible = Math.abs(point.x) <= 1 && Math.abs(point.y) <= 1 && Math.abs(point.z) <= 1;
        project(i, visible ? (1 + point.x) * 50 : 0, visible ? (1 - point.y) * 50 : 0, visible);
      });
    },
  };
}
