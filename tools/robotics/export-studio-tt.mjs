// Usage: node tools/robotics/export-studio-tt.mjs <Studio checkout> <output.glb> [user|round]
// Reuses the same pinned Three release as Studio and the Lab browser.
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const [checkout, output, preset = 'user'] = process.argv.slice(2);
if (!checkout || !output) throw new Error('Expected a Studio checkout and an output GLB path');
const revision = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim();
const requireWeb = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const threeModule = resolve(dirname(requireWeb.resolve('three')), 'three.module.js');
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'three' || specifier.startsWith('three/')) {
      const path = specifier === 'three' ? threeModule : requireWeb.resolve(specifier);
      return { url: pathToFileURL(path).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

const THREE = await import('three');
const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
const { MeshoptSimplifier } = await import('three/addons/libs/meshopt_simplifier.module.js');
const { mergeVertices, mergeGeometries } =
  await import('three/addons/utils/BufferGeometryUtils.js');
const { buildRobotPresetModel, robotPresetComponent } = await import(
  pathToFileURL(resolve(checkout, 'src/robot-presets-v14.js')).href
);
await MeshoptSimplifier.ready;
if (!['user', 'round'].includes(preset)) throw new Error('Unknown Studio rover preset');
const source = buildRobotPresetModel(robotPresetComponent(preset));
source.updateMatrixWorld(true);
// Studio uses -Z for forward and +Y for up. Lab uses +X and +Z respectively.
const axes = new THREE.Matrix4().set(0, 0, -1, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);
const outputScene = new THREE.Group();
outputScene.name = preset === 'user' ? 'StudioTT' : 'StudioRound';
outputScene.userData = { sourceRevision: revision, sourcePreset: preset, unit: 'metre' };
const painted = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.68,
  metalness: 0.12,
});

function exportPart(name, pivot, meshes) {
  const centre = pivot.clone().applyMatrix4(axes);
  const shift = new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z).multiply(axes);
  const pieces = [];
  for (const mesh of meshes) {
    const material = mesh.material;
    // Studio's pre-rendered lettering is a transparent texture. Never turn a
    // rectangular decal into an opaque plate when discarding the texture.
    if (material.map || material.alphaMap || mesh.userData.printedLabel || material.opacity < 0.35)
      continue;
    if (Array.isArray(material))
      throw new Error('Unrecognised multi-material Studio part: ' + name);
    const geometry = mesh.geometry.clone().applyMatrix4(shift.clone().multiply(mesh.matrixWorld));
    for (const key of Object.keys(geometry.attributes)) {
      if (key !== 'position' && key !== 'normal') geometry.deleteAttribute(key);
    }
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    const count = geometry.attributes.position.count;
    const color = new Uint8Array(count * 3);
    const rgb = material.color.toArray().map((channel) => Math.round(255 * Math.min(1, channel)));
    for (let index = 0; index < color.length; index += 3) color.set(rgb, index);
    geometry.setAttribute('color', new THREE.Uint8BufferAttribute(color, 3, true));
    if (!geometry.index) geometry.setIndex(Array.from({ length: count }, (_, i) => i));
    pieces.push(geometry);
  }
  if (!pieces.length) return;
  const welded = mergeVertices(mergeGeometries(pieces), 0.000001);
  const positions = welded.attributes.position;
  const normals = welded.attributes.normal;
  const colors = welded.attributes.color;
  const attributes = new Float32Array(positions.count * 6);
  for (let i = 0; i < positions.count; i++) {
    attributes.set(
      [
        normals.getX(i),
        normals.getY(i),
        normals.getZ(i),
        colors.getX(i),
        colors.getY(i),
        colors.getZ(i),
      ],
      i * 6,
    );
  }
  const indices = welded.index.array;
  const target = Math.max(3, Math.floor((indices.length * 0.22) / 3) * 3);
  const [simplified] = MeshoptSimplifier.simplifyWithAttributes(
    indices,
    positions.array,
    3,
    attributes,
    6,
    [0.15, 0.15, 0.15, 1, 1, 1],
    null,
    target,
    0.003,
    ['Permissive'],
  );
  const used = [...new Set(simplified)];
  const compact = new Map(used.map((id, i) => [id, i]));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(
      used.flatMap((i) => [positions.getX(i), positions.getY(i), positions.getZ(i)]),
      3,
    ),
  );
  // Preserve the normals and colours of the source materials at retained vertices.
  geometry.setAttribute(
    'normal',
    new THREE.Float32BufferAttribute(
      used.flatMap((i) => [normals.getX(i), normals.getY(i), normals.getZ(i)]),
      3,
    ),
  );
  geometry.setAttribute(
    'color',
    new THREE.Uint8BufferAttribute(
      used.flatMap((i) => Array.from(colors.array.slice(i * 3, i * 3 + 3))),
      3,
      true,
    ),
  );
  geometry.setIndex(Array.from(simplified, (id) => compact.get(id)));
  const output = new THREE.Mesh(geometry, painted);
  output.name = name;
  output.position.copy(centre);
  outputScene.add(output);
}

for (const part of source.children) {
  const meshes = [];
  part.traverseVisible((node) => {
    if (node.isMesh) meshes.push(node);
  });
  const spinner = part.getObjectByName('spin');
  if (spinner && (part.name === 'wheelLeft' || part.name === 'wheelRight')) {
    const turning = new Set();
    spinner.traverseVisible((node) => {
      if (node.isMesh) turning.add(node);
    });
    exportPart(part.name, part.position, [...turning]);
    exportPart(
      part.name + 'EncoderMount',
      part.position,
      meshes.filter((mesh) => !turning.has(mesh)),
    );
  } else {
    exportPart(part.name, part.position, meshes);
  }
}

// GLTFExporter uses the browser FileReader callback for its two binary Blob
// stages. Both are native Node Blob.arrayBuffer reads in this offline tool.
globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend?.();
  }
};
const glb = await new GLTFExporter().parseAsync(outputScene, { binary: true });
await writeFile(output, new Uint8Array(glb));
console.log(
  'Exported %d CAD part groups (%d bytes) from %s',
  outputScene.children.length,
  glb.byteLength,
  revision,
);
