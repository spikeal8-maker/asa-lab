import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BufferGeometry, Color, LineBasicMaterial, LineSegments, Mesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it } from 'vitest';
import { studioRobotColors } from '../assets/studio-constructor/native.js';
import { styleStudioEv3 } from '../studio-ev3-model';
import { disposeStudioModel } from '../studio-model-resources';

// Generated independently with THREE.EdgesGeometry at 37 degrees for the dual sensor GLB.
// For each mesh in scene order, hash [mesh name, layer number, vertex count]
// as JSON followed by its original non-indexed Float32 XYZ bytes, little-endian.
// The two wheel instances count separately even though their buffers are shared.
const originalEdges = '61e813ee35a9c8bdf9f54601956b73414f8aa18722569a2bbe95a0273e2d1443';

it('preserves every EV3 outline endpoint and tint while sharing the mesh position buffers', async () => {
  const glb = readFileSync('apps/web/src/robotics/assets/studio-ev3.glb');
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(glb).buffer, '');
  const digest = createHash('sha256');
  const shared = new Map<BufferGeometry, BufferGeometry[]>();
  const layers = [
    { color: new Color(studioRobotColors.outline), opacity: 0.56, segments: 0 },
    { color: new Color(studioRobotColors.metal), opacity: 0.3, segments: 0 },
  ];
  try {
    await styleStudioEv3(scene);
    // Tyres and cables use their own surface finish even where the GLB shares ABS.
    const roughness = new Set<number>();
    scene.traverse((node) => {
      if (node instanceof Mesh) roughness.add(node.material.roughness);
    });
    for (const finish of [0.89, 0.71, 0.48]) expect(roughness.has(finish)).toBe(true);
    scene.traverse((mesh) => {
      if (!(mesh instanceof Mesh)) return;
      const positions = mesh.geometry.getAttribute('position');
      const lines = mesh.children.filter((child) => child instanceof LineSegments);
      expect(lines.length, mesh.name).toBe(2);
      const previous = shared.get(mesh.geometry);
      for (const [layer, line] of lines.entries()) {
        const label = mesh.name + ' layer ' + layer;
        const expected = layers[layer]!;
        if (!(line.material instanceof LineBasicMaterial)) throw new Error(label + ' material');
        expect(line.material.color.equals(expected.color), label).toBe(true);
        expect(line.material.opacity, label).toBe(expected.opacity);
        expect(line.geometry.getAttribute('position') === positions, label).toBe(true);
        if (previous) expect(line.geometry === previous[layer], label).toBe(true);
        const index = line.geometry.getIndex();
        if (!index || index.count % 2 !== 0) throw new Error(label + ' requires indexed pairs');
        expected.segments += index.count / 2;
        digest.update(JSON.stringify([mesh.name, layer, index.count]));
        const coordinates = Buffer.alloc(index.count * 12);
        for (let i = 0; i < index.count; i++) {
          const vertex = index.getX(i);
          coordinates.writeFloatLE(positions.getX(vertex), i * 12);
          coordinates.writeFloatLE(positions.getY(vertex), i * 12 + 4);
          coordinates.writeFloatLE(positions.getZ(vertex), i * 12 + 8);
        }
        digest.update(coordinates);
      }
      shared.set(
        mesh.geometry,
        lines.map((line) => line.geometry),
      );
    });
    expect(shared.size).toBe(22);
    expect(layers.map((layer) => layer.segments)).toEqual([104137, 38817]);
    expect(digest.digest('hex')).toBe(originalEdges);
  } finally {
    disposeStudioModel(scene);
  }
});
