import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Mesh, MeshStandardMaterial, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it } from 'vitest';

async function load(filename: string) {
  const data = await readFile(new URL(`../assets/${filename}`, import.meta.url));
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, '');
  const parts = new Map<string, Mesh>();
  const assembly = scene.getObjectByName('StudioTT')!;
  assembly.traverse((part: Object3D) => {
    if (part instanceof Mesh) parts.set(part.name, part);
  });
  const triangles = [...parts.values()].reduce((total, part) => {
    return total + part.geometry.index!.count / 3;
  }, 0);
  return { assembly, parts, triangles, bytes: data.byteLength };
}

it('keeps the original Studio CAD pivots and painted parts within field detail budgets', async () => {
  const [full, medium, distant] = await Promise.all([
    load('studio-tt.glb'),
    load('studio-tt-lod.glb'),
    load('studio-tt-distant.glb'),
  ]);
  expect(medium.bytes).toBeLessThan(full.bytes / 2);
  expect(medium.triangles).toBeLessThan(full.triangles / 2);
  expect(distant.bytes).toBeLessThan(300_000);
  expect(distant.triangles).toBeLessThan(6_000);

  for (const tier of [medium, distant]) {
    expect(tier.assembly.userData).toEqual(full.assembly.userData);
    expect([...tier.parts.keys()]).toEqual([...full.parts.keys()]);
    for (const [name, source] of full.parts) {
      const part = tier.parts.get(name)!;
      expect(part.position.toArray()).toEqual(source.position.toArray());
      expect(part.quaternion.toArray()).toEqual(source.quaternion.toArray());
      expect(part.geometry.index!.count).toBeGreaterThan(0);
      expect(part.geometry.hasAttribute('normal')).toBe(true);
      expect(part.geometry.hasAttribute('color')).toBe(true);
      expect(part.material).toBeInstanceOf(MeshStandardMaterial);
      expect((part.material as MeshStandardMaterial).vertexColors).toBe(true);
    }
    for (const name of ['wheelLeft', 'wheelRight', 'chassis']) {
      const source = full.parts.get(name)!.geometry;
      const part = tier.parts.get(name)!.geometry;
      source.computeBoundingBox();
      part.computeBoundingBox();
      const maximumShift = name === 'chassis' ? 0 : 0.003;
      expect(part.boundingBox!.min.distanceTo(source.boundingBox!.min)).toBeLessThanOrEqual(
        maximumShift,
      );
      expect(part.boundingBox!.max.distanceTo(source.boundingBox!.max)).toBeLessThanOrEqual(
        maximumShift,
      );
    }
  }
});
