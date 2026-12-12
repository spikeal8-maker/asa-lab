// Usage: node tools/robotics/export-studio-tt.mjs <Studio checkout> <output.glb> [user|round]
// Use "markings" as the preset and a .json output to export inspector decals.
// For "field-lod" or "field-distant", pass the existing Studio TT GLB instead of a checkout.
// Reuses the same pinned Three release as Studio and the Lab browser.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL, URL } from 'node:url';

const [checkout, output, preset = 'user'] = process.argv.slice(2);
if (!checkout || !output) throw new Error('Expected a Studio checkout and an output GLB path');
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

// GLTFExporter uses the browser FileReader callback for its two binary Blob
// stages. Both are native Node Blob.arrayBuffer reads in this offline tool.
globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend?.();
  }
};

if (preset === 'field-lod' || preset === 'field-distant') {
  const distant = preset === 'field-distant';
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const bytes = await readFile(checkout);
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
  const assembly = scene.getObjectByName('StudioTT');
  if (!assembly) throw new Error('Expected the Studio TT field assembly');
  await MeshoptSimplifier.ready;
  let originalTriangles = 0;
  let reducedTriangles = 0;
  for (const mesh of assembly.children) {
    const geometry = mesh.geometry;
    const { position, normal, color } = geometry.attributes;
    const indices = Uint32Array.from(geometry.index.array);
    const attributes = new Float32Array(position.count * 6);
    for (let i = 0; i < position.count; i++) {
      attributes.set(
        [
          normal.getX(i),
          normal.getY(i),
          normal.getZ(i),
          color.getX(i),
          color.getY(i),
          color.getZ(i),
        ],
        i * 6,
      );
    }
    // Protect the bounds used to fit the chassis, and limit changes to the other silhouettes.
    const locked = new Uint8Array(position.count);
    for (const component of [0, 1, 2]) {
      let minimum = 0;
      let maximum = 0;
      for (let i = 1; i < position.count; i++) {
        const value = position.getComponent(i, component);
        if (value < position.getComponent(minimum, component)) minimum = i;
        if (value > position.getComponent(maximum, component)) maximum = i;
      }
      locked[minimum] = locked[maximum] = 1;
    }
    // Keep the front transducers and edge-mounted board recognizable at field scale.
    const distantError = mesh.name === 'sensor' ? 0.035 : 0.082;
    const [reduced] = MeshoptSimplifier.simplifyWithAttributes(
      indices,
      position.array,
      3,
      attributes,
      6,
      distant ? [0.025, 0.025, 0.025, 0.09, 0.09, 0.09] : [0.15, 0.15, 0.15, 1, 1, 1],
      locked,
      Math.max(3, Math.floor((indices.length * (distant ? 0.035 : 0.24)) / 3) * 3),
      distant ? distantError : 0.009,
      ['Permissive'],
    );
    originalTriangles += indices.length / 3;
    reducedTriangles += reduced.length / 3;
    const vertices = [...new Set(reduced)];
    const remap = new Map(vertices.map((id, i) => [id, i]));
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      const { itemSize, normalized } = attribute;
      const compact = new THREE.BufferAttribute(
        new attribute.array.constructor(vertices.length * itemSize),
        itemSize,
        normalized,
      );
      vertices.forEach((id, i) => {
        // GLTFLoader can expose padded RGB bytes through an interleaved attribute.
        for (let component = 0; component < itemSize; component++) {
          compact.setComponent(i, component, attribute.getComponent(id, component));
        }
      });
      geometry.setAttribute(name, compact);
    }
    geometry.setIndex(Array.from(reduced, (id) => remap.get(id)));
  }
  const glb = await new GLTFExporter().parseAsync(assembly, { binary: true });
  await writeFile(output, new Uint8Array(glb));
  console.log(
    'Field LOD: %d → %d triangles (%d bytes)',
    originalTriangles,
    reducedTriangles,
    glb.byteLength,
  );
  process.exit(0);
}

const revision = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim();
const { buildRobotPresetModel, robotPresetComponent, robotPresetConfig } = await import(
  pathToFileURL(resolve(checkout, 'src/robot-presets-v14.js')).href
);

function exportMarkings(preset) {
  const model = buildRobotPresetModel(robotPresetComponent(preset));
  model.updateMatrixWorld(true);
  const markings = [];
  model.traverseVisible((mesh) => {
    if (!mesh.isMesh || !mesh.userData.printedLabel) return;
    const { data, width, height } = mesh.material.map.image;
    const mask = Buffer.alloc(Math.ceil((width * height) / 8));
    let rgb;
    for (let index = 0; index < width * height; index++) {
      const offset = index * 4;
      if (!data[offset + 3]) continue;
      const pixel = Array.from(data.subarray(offset, offset + 3));
      rgb ??= pixel;
      if (data[offset + 3] !== 255 || pixel.some((value, channel) => value !== rgb[channel])) {
        throw new Error('Expected the Studio decal to have one solid ink color');
      }
      mask[index >> 3] |= 1 << (index % 8);
    }
    const position = mesh.geometry.attributes.position.clone().applyMatrix4(mesh.matrixWorld);
    markings.push({
      label: mesh.userData.printedLabel,
      width,
      height,
      rgb,
      mask: mask.toString('base64'),
      position: Array.from(position.array, (value) => Number(value.toFixed(7))),
      uv: Array.from(mesh.geometry.attributes.uv.array),
      index: Array.from(mesh.geometry.index.array),
      flipY: mesh.material.map.flipY,
    });
  });
  return markings;
}

if (preset === 'markings') {
  const { getRobotMechanics } = await import(
    pathToFileURL(resolve(checkout, 'src/mechanics-v5.js')).href
  );
  const visuals = { revision };
  for (const id of ['user', 'round']) {
    const { width, depth } = getRobotMechanics(robotPresetConfig(id));
    // The Studio contact disc uses chassis layout dimensions, not wheel track.
    const widthOnFloor = width * 1.4;
    const depthOnFloor = depth * 1.3;
    const radius = Math.max(widthOnFloor, depthOnFloor) * 0.55;
    visuals[id] = {
      contact: {
        xRadius: radius,
        zRadius: (radius * depthOnFloor) / Math.max(widthOnFloor, depthOnFloor),
      },
      markings: exportMarkings(id),
    };
  }
  await writeFile(output, JSON.stringify(visuals) + '\n');
  process.exit(0);
}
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

const glb = await new GLTFExporter().parseAsync(outputScene, { binary: true });
await writeFile(output, new Uint8Array(glb));
console.log(
  'Exported %d CAD part groups (%d bytes) from %s',
  outputScene.children.length,
  glb.byteLength,
  revision,
);
