import * as THREE from 'three';

export function disposeStudioModel(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((child) => {
    if (!(
      child instanceof THREE.Mesh ||
      child instanceof THREE.Line ||
      child instanceof THREE.Points
    ))
      return;
    if (child instanceof THREE.InstancedMesh) child.dispose();
    geometries.add(child.geometry);
    for (const item of Array.isArray(child.material) ? child.material : [child.material])
      materials.add(item);
  });
  for (const item of geometries) item.dispose();
  for (const item of materials) {
    for (const value of Object.values(item))
      if (value instanceof THREE.Texture) textures.add(value);
    item.dispose();
  }
  for (const texture of textures) {
    const image: unknown = texture.source.data;
    if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) image.close();
    texture.dispose();
  }
}
