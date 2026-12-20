import * as THREE from 'three';
import type { ThreeDNode } from '@asa-lab/three-d';
import { createPrimitiveGeometry } from '@asa-lab/three-d/geometry';
export {
  createPrimitiveGeometry,
  createPrimitiveGeometryForKind,
  measureTextWidthAtHeight,
} from '@asa-lab/three-d/geometry';
import { createCadSolidMaterial } from './cad-appearance';

const MODEL_EDGE_COLOR = '#263d47';
const MODEL_EDGE_THRESHOLD_DEGREES = 24;
export const MODEL_EDGE_NAME = 'ASA model hard edges';
export { createCadSurfaceColor } from './cad-appearance';

export function addModelOutlineGeometry(
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>,
  edgeGeometry: THREE.BufferGeometry,
  operation: ThreeDNode['operation'] = 'solid',
): void {
  const material = new THREE.LineBasicMaterial({
    color: operation === 'hole' ? '#526169' : MODEL_EDGE_COLOR,
    transparent: true,
    opacity: operation === 'hole' ? 0.58 : 0.86,
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
  });

  const edges = new THREE.LineSegments(edgeGeometry, material);
  edges.name = MODEL_EDGE_NAME;
  edges.renderOrder = 4;
  edges.raycast = () => {};
  edges.userData['modelOutline'] = true;
  mesh.add(edges);
}

/**
 * Adds only real hard edges. A back-face silhouette mesh used to cover whole
 * faces at common camera angles, making bright solids appear almost black.
 * Edges remain children of the mesh and do not affect saved/printable geometry.
 */
export function addModelOutlines(
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>,
  operation: ThreeDNode['operation'] = 'solid',
): void {
  addModelOutlineGeometry(
    mesh,
    new THREE.EdgesGeometry(mesh.geometry, MODEL_EDGE_THRESHOLD_DEGREES),
    operation,
  );
}

export function createNodeObject(node: ThreeDNode): THREE.Group {
  const group = new THREE.Group();
  group.name = node.name;
  group.userData['nodeId'] = node.id;
  const material =
    node.operation === 'hole'
      ? new THREE.MeshStandardMaterial({
          color: '#b9c4cc',
          emissive: '#000000',
          emissiveIntensity: 0,
          roughness: 0.9,
          metalness: 0,
          transparent: true,
          opacity: 0.36,
          depthWrite: false,
        })
      : createCadSolidMaterial(node.color, node.opacity);
  const mesh = new THREE.Mesh(createPrimitiveGeometry(node), material);
  mesh.name = `${node.name}:mesh`;
  mesh.userData['nodeId'] = node.id;
  mesh.scale.set(node.dimensions.width, node.dimensions.height, node.dimensions.depth);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  addModelOutlines(mesh, node.operation);
  group.add(mesh);
  applyNodeTransform(group, node);
  group.visible = node.visible;
  return group;
}

export function applyNodeTransform(group: THREE.Group, node: ThreeDNode): void {
  const toRadians = Math.PI / 180;
  group.position.set(
    node.transform.position.x,
    node.transform.position.y,
    node.transform.position.z,
  );
  group.rotation.set(
    node.transform.rotation.x * toRadians,
    node.transform.rotation.y * toRadians,
    node.transform.rotation.z * toRadians,
  );
  group.scale.set(node.transform.scale.x, node.transform.scale.y, node.transform.scale.z);
}

export function disposeObject(object: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  object.traverse((child) => {
    const renderable = child as THREE.Object3D & {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
    };
    if (renderable.geometry) geometries.add(renderable.geometry);
    if (Array.isArray(renderable.material)) {
      renderable.material.forEach((material) => materials.add(material));
    } else if (renderable.material) {
      materials.add(renderable.material);
    }
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
}
