import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [source, output, creditOutput] = process.argv.slice(2);
if (!source || !output)
  throw new Error(
    'Usage: node build-ev3-45544.mjs <source directory> <destination.glb> [file credits path]',
  );

const requireFromWeb = createRequire(path.resolve('apps/web/package.json'));
const three = path.dirname(path.dirname(requireFromWeb.resolve('three')));
const requireFromThreeTypes = createRequire(requireFromWeb.resolve('@types/three/package.json'));
const { MeshoptEncoder, MeshoptSimplifier } = await import(
  pathToFileURL(requireFromThreeTypes.resolve('meshoptimizer'))
);
await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const { Box3, DoubleSide, Matrix4, Vector3 } = await import(
  pathToFileURL(path.join(three, 'build/three.module.js'))
);
const { GLTFLoader } = await import(
  pathToFileURL(path.join(three, 'examples/jsm/loaders/GLTFLoader.js'))
);
const { LDrawLoader } = await import(
  pathToFileURL(path.join(three, 'examples/jsm/loaders/LDrawLoader.js'))
);

const hashes = {
  driving_base_chassis: '60f194f21d1065fedfe5573bc408d6a88d6b36bb83ccbf2fa31af20779635e37',
  driving_base_wheel: 'a8b892b1f51bf2091b313a835b2a274991e9fc0575d64e230f186239a18e2f5e',
  large_motor: '9aa1c55e48e50e66ef9b6cecb62bbacadcd4011d55655b04d2e3c6294701a346',
  touch_sensor: 'e141566902661124ccf27aad5edeff381e80e0ba7ed45a71737cf0cd022e3a2d',
  ultrasonic_sensor: '4c2ae63ea6e0a574e985b04a4c5dcedb2f36a132ee666ddc9bac9e0590db2841',
};

const loader = new GLTFLoader();
const sourceMeshes = {};
await Promise.all(
  Object.entries(hashes).map(async ([name, hash]) => {
    const data = await readFile(path.join(source, name + '_model.glb'));
    if (createHash('sha256').update(data).digest('hex') !== hash) {
      throw new Error('Source hash mismatch for ' + name);
    }
    sourceMeshes[name] = (
      await loader.parseAsync(
        data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
        '',
      )
    ).scene;
  }),
);

globalThis.ProgressEvent ??= class extends Event {
  constructor(type, data) {
    super(type);
    Object.assign(this, data);
  }
};
const { LDrawConditionalLineMaterial } = await import(
  pathToFileURL(path.join(three, 'examples/jsm/materials/LDrawConditionalLineMaterial.js'))
);
const ldraw = new LDrawLoader().setConditionalLineMaterial(LDrawConditionalLineMaterial);
const ldrawRoot = path.resolve(source, 'ldraw');
const originalFetch = globalThis.fetch;
const ldrawCredits = new Map();
globalThis.fetch = async (input, options) => {
  const request = new URL(input instanceof Request ? input.url : input);
  if (request.hostname !== 'ldraw.invalid') return originalFetch(input, options);
  const target = path.resolve(ldrawRoot, '.' + decodeURIComponent(request.pathname));
  if (!target.startsWith(ldrawRoot + path.sep)) return new Response(null, { status: 404 });
  try {
    const contents = await readFile(target, 'utf8');
    const author = contents.match(/^0 Author: (.+)/m)?.[1]?.trim();
    const license = contents.match(/^0 !LICENSE (.+)/m)?.[1]?.trim();
    if (author && license) ldrawCredits.set(path.relative(ldrawRoot, target), [author, license]);
    return new Response(contents, { headers: { 'Content-Type': 'text/plain' } });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return new Response(null, { status: 404 });
  }
};
try {
  ldraw.setPartsLibraryPath('https://ldraw.invalid/');
  await ldraw.preloadMaterials('https://ldraw.invalid/LDConfig.ldr');
  for (const [component, [color, id]] of Object.entries({
    color_sensor: [71, '95650'],
    gyro_sensor: [71, '99380'],
    color_beam: [0, '60483'],
    color_block: [0, '41678'],
    gyro_beam: [72, '32348'],
  })) {
    const assembled =
      '0 ASA EV3 ' + component + '\n1 ' + color + ' 0 0 0 1 0 0 0 1 0 0 0 1 ' + id + '.dat\n';
    sourceMeshes[component] = await new Promise((resolve, reject) =>
      ldraw.parse(assembled, resolve, reject),
    );
  }
} finally {
  globalThis.fetch = originalFetch;
}

const doc = {
  asset: {
    version: '2.0',
    copyright: 'RobotDSL Team and LDraw contributors. See studio-ev3-attribution.txt.',
    generator: 'ASA Lab EV3 45544 assembly',
  },
  scene: 0,
  scenes: [{ name: 'EV3 Driving Base', nodes: [0] }],
  nodes: [],
  meshes: [],
  materials: [],
  accessors: [],
  bufferViews: [],
  buffers: [],
  extensionsUsed: ['EXT_meshopt_compression'],
  extensionsRequired: ['EXT_meshopt_compression'],
};
const chunks = [];
let length = 0;
let fallbackLength = 0;
let sourceTriangles = 0;
let exportedTriangles = 0;
const materialIds = new Map();

function accessor(array, type, componentType, target, limits = {}) {
  const raw = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  const elements = type === 'SCALAR' ? 1 : type === 'VEC3' ? 3 : 4;
  const count = array.length / elements;
  const stride = elements * array.BYTES_PER_ELEMENT;
  const mode = target === 34963 ? 'TRIANGLES' : 'ATTRIBUTES';
  const compressed = MeshoptEncoder.encodeGltfBuffer(raw, count, stride, mode);
  const offset = length;
  chunks.push(compressed);
  length += compressed.length;
  const padding = (4 - (length % 4)) % 4;
  if (padding) chunks.push(Buffer.alloc(padding));
  length += padding;
  const bufferView =
    doc.bufferViews.push({
      buffer: 1,
      byteOffset: fallbackLength,
      byteLength: raw.length,
      ...(target === 34962 ? { byteStride: stride } : {}),
      target,
      extensions: {
        EXT_meshopt_compression: {
          buffer: 0,
          byteOffset: offset,
          byteLength: compressed.length,
          byteStride: stride,
          count,
          mode,
        },
      },
    }) - 1;
  fallbackLength += raw.length + ((4 - (raw.length % 4)) % 4);
  return (
    doc.accessors.push({
      bufferView,
      componentType,
      type,
      count,
      ...limits,
    }) - 1
  );
}

function finishMesh(name, sources) {
  const batches = new Map();
  for (const { object, matrix = new Matrix4() } of sources) {
    object.updateMatrixWorld(true);
    object.traverse((child) => {
      if (!child.isMesh) return;
      const transform = matrix.clone().multiply(child.matrixWorld);
      const positions = child.geometry.getAttribute('position');
      const normals = child.geometry.getAttribute('normal');
      const geometryIndex = child.geometry.getIndex();
      const groups = child.geometry.groups.length
        ? child.geometry.groups
        : [{ start: 0, count: geometryIndex?.count ?? positions.count, materialIndex: 0 }];
      for (const { start, count, materialIndex } of groups) {
        const material = Array.isArray(child.material)
          ? child.material[materialIndex]
          : child.material;
        const transparent = material.opacity < 1;
        const metal = (material.metalness ?? 0) > 0.5;
        const group = JSON.stringify([transparent, metal, material.side === DoubleSide]);
        const color = [
          ...material.color
            .toArray()
            .map((value) => Math.round(Math.max(0, Math.min(1, value)) * 255)),
          Math.round(material.opacity * 255),
        ];
        if (!batches.has(group))
          batches.set(group, {
            positions: [],
            normals: [],
            colors: [],
            index: [],
            vertices: new Map(),
          });
        const batch = batches.get(group);
        const point = new Vector3();
        const normal = new Vector3();
        for (let cursor = start; cursor < start + count; cursor += 1) {
          const index = geometryIndex ? geometryIndex.getX(cursor) : cursor;
          point.fromBufferAttribute(positions, index).applyMatrix4(transform);
          normal.fromBufferAttribute(normals, index).transformDirection(transform);
          const coordinates = [...point.toArray(), ...normal.toArray()].map((value) =>
            Math.round(value * 1e6),
          );
          const key = coordinates.join(',') + ',' + color.join(',');
          if (!batch.vertices.has(key)) {
            batch.vertices.set(key, batch.positions.length / 3);
            batch.positions.push(...coordinates.slice(0, 3).map((value) => value / 1e6));
            batch.normals.push(...coordinates.slice(3).map((value) => value / 1e6));
            batch.colors.push(...color);
          }
          batch.index.push(batch.vertices.get(key));
        }
      }
    });
  }
  const primitives = [];
  for (const [key, batch] of batches) {
    const [transparent, metal, doubleSided] = JSON.parse(key);
    if (!materialIds.has(key)) {
      materialIds.set(
        key,
        doc.materials.push({
          name: [
            transparent ? 'Translucent' : 'Opaque',
            metal ? 'metal' : 'plastic',
            doubleSided ? '(both sides)' : '',
          ]
            .join(' ')
            .trim(),
          pbrMetallicRoughness: {
            metallicFactor: metal ? 1 : 0,
            roughnessFactor: transparent ? 0.16 : metal ? 0.32 : 0.48,
          },
          alphaMode: transparent ? 'BLEND' : 'OPAQUE',
          doubleSided,
        }) - 1,
      );
    }
    const sourcePositions = new Float32Array(batch.positions);
    let triangleIndices = new Uint32Array(batch.index);
    const originalCount = triangleIndices.length;
    if (originalCount > 300) {
      // Limit simplification to 0.12 mm of local-space geometric/attribute error.
      const attributes = new Float32Array((sourcePositions.length / 3) * 7);
      for (let vertex = 0; vertex < sourcePositions.length / 3; vertex += 1) {
        attributes.set(batch.normals.slice(vertex * 3, vertex * 3 + 3), vertex * 7);
        attributes.set(
          batch.colors.slice(vertex * 4, vertex * 4 + 4).map((value) => value / 255),
          vertex * 7 + 3,
        );
      }
      [triangleIndices] = MeshoptSimplifier.simplifyWithAttributes(
        triangleIndices,
        sourcePositions,
        3,
        attributes,
        7,
        [0.002, 0.002, 0.002, 0.02, 0.02, 0.02, 0.02],
        null,
        Math.floor((originalCount * 0.72) / 3) * 3,
        0.00012,
        ['ErrorAbsolute', 'LockBorder'],
      );
    }
    sourceTriangles += originalCount / 3;
    exportedTriangles += triangleIndices.length / 3;
    const [remap, vertexCount] = MeshoptEncoder.reorderMesh(triangleIndices, true, true);
    const position = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const colors = new Uint8Array(vertexCount * 4);
    for (let vertex = 0; vertex < remap.length; vertex += 1) {
      const next = remap[vertex];
      if (next >= vertexCount) continue;
      position.set(sourcePositions.subarray(vertex * 3, vertex * 3 + 3), next * 3);
      normals.set(batch.normals.slice(vertex * 3, vertex * 3 + 3), next * 3);
      colors.set(batch.colors.slice(vertex * 4, vertex * 4 + 4), next * 4);
    }
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let index = 0; index < position.length; index += 1) {
      const axis = index % 3;
      min[axis] = Math.min(min[axis], position[index]);
      max[axis] = Math.max(max[axis], position[index]);
    }
    const shortIndices = position.length / 3 <= 65536;
    const indices = shortIndices ? new Uint16Array(triangleIndices) : triangleIndices;
    primitives.push({
      attributes: {
        POSITION: accessor(position, 'VEC3', 5126, 34962, { min, max }),
        NORMAL: accessor(normals, 'VEC3', 5126, 34962),
        COLOR_0: accessor(colors, 'VEC4', 5121, 34962, { normalized: true }),
      },
      indices: accessor(indices, 'SCALAR', shortIndices ? 5123 : 5125, 34963),
      material: materialIds.get(key),
    });
  }
  if (!primitives.length) throw new Error('Missing triangles for ' + name);
  return doc.meshes.push({ name, primitives }) - 1;
}

const sourceToWorld = new Matrix4().set(0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1);
const ldrawToSource = new Matrix4().set(
  0,
  0,
  -0.0004,
  0,
  0.0004,
  0,
  0,
  0,
  0,
  -0.0004,
  0,
  0,
  0,
  0,
  0,
  1,
);
const colorDown = new Matrix4().set(0, -0.0004, 0, 0, 0.0004, 0, 0, 0, 0, 0, 0.0004, 0, 0, 0, 0, 1);
const colorBeam = new Matrix4().set(0, 0, 0.0004, 0, 0, 0.0004, 0, 0, -0.0004, 0, 0, 0, 0, 0, 0, 1);
const gyroBeam = new Matrix4().set(-0.0004, 0, 0, 0, 0, 0.0004, 0, 0, 0, 0, -0.0004, 0, 0, 0, 0, 1);
const positioned = (name, x, y, z, rotation = new Matrix4()) => ({
  object: sourceMeshes[name],
  matrix: new Matrix4().makeTranslation(x, y, z).multiply(rotation),
});
const pitch = -Math.atan2(0.003, 0.104);
const rootMatrix = new Matrix4()
  .makeTranslation(0, 0.028, 0)
  .multiply(new Matrix4().makeRotationX(pitch))
  .multiply(sourceToWorld);

function addNode(node, parent) {
  const id = doc.nodes.push(node) - 1;
  if (parent !== undefined) (doc.nodes[parent].children ??= []).push(id);
  return id;
}
const root = addNode({ name: 'EV3 Driving Base 45544', matrix: rootMatrix.toArray() });

const motorOrientation = new Matrix4().makeRotationZ(-Math.PI / 2);
const chassis = finishMesh('Chassis and motors', [
  { object: sourceMeshes.driving_base_chassis },
  positioned('large_motor', 0, 0.024, 0, motorOrientation),
  positioned('large_motor', 0, -0.024, 0, motorOrientation),
]);
addNode({ name: 'Chassis, EV3 brick, drive motors and caster', mesh: chassis }, root);
const wheel = finishMesh('56 mm Technic wheel and tire', [
  { object: sourceMeshes.driving_base_wheel },
]);
addNode({ name: 'Left drive wheel', mesh: wheel, translation: [0, 0.0656, 0] }, root);
addNode(
  {
    name: 'Right drive wheel',
    mesh: wheel,
    translation: [0, -0.0656, 0],
    rotation: [1, 0, 0, 0],
  },
  root,
);

const mounts = [
  {
    name: 'Touch sensor',
    component: 'touch_sensor',
    local: [0.087, 0.054, 0.014],
    facing: [1, 0, 0],
    port: 1,
  },
  {
    name: 'Gyro sensor',
    component: 'gyro_sensor',
    local: [-0.109, 0, 0.052],
    facing: [0, 0, 1],
    port: 2,
    matrix: ldrawToSource,
    bracket: [
      positioned('gyro_beam', 0.022, -0.005, -0.008, gyroBeam),
      positioned('gyro_beam', 0.022, 0.005, -0.008, gyroBeam),
    ],
  },
  {
    name: 'Color sensor',
    component: 'color_sensor',
    local: [0.065, -0.059, 0.014],
    facing: [0, 0, -1],
    port: 3,
    matrix: colorDown,
    bracket: [
      positioned('color_beam', -0.005, 0.004, -0.014, colorBeam),
      positioned('color_block', 0.002, 0.001, -0.004, colorDown),
    ],
  },
  {
    name: 'Ultrasonic sensor',
    component: 'ultrasonic_sensor',
    local: [0.071, 0, 0.005],
    facing: [1, 0, 0],
    port: 4,
  },
];
for (const { name, component, local, facing, port, matrix, bracket = [] } of mounts) {
  const mesh = finishMesh(name, [{ object: sourceMeshes[component], matrix }, ...bracket]);
  const node = addNode({ name, mesh, translation: local, extras: { ev3Port: port } }, root);
  const offset =
    component === 'color_sensor'
      ? [0.0186, 0, -0.028]
      : component === 'gyro_sensor'
        ? [0.012, 0, 0.013]
        : [0, 0, 0];
  addNode(
    {
      name: name + ' reference',
      translation: offset,
      extras: { sourceFacing: facing, ev3Port: port },
    },
    node,
  );
}
addNode({ name: 'Rear caster center', translation: [-0.104, 0, -0.016] }, root);

const binary = Buffer.concat(chunks, length);
doc.buffers.push(
  { byteLength: binary.length },
  { byteLength: fallbackLength, extensions: { EXT_meshopt_compression: { fallback: true } } },
);
let json = Buffer.from(JSON.stringify(doc));
json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
const header = Buffer.alloc(20);
header.write('glTF', 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(header.length + json.length + 8 + binary.length, 8);
header.writeUInt32LE(json.length, 12);
header.write('JSON', 16);
const binaryHeader = Buffer.alloc(8);
binaryHeader.writeUInt32LE(binary.length, 0);
binaryHeader.write('BIN\0', 4);
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, Buffer.concat([header, json, binaryHeader, binary]));
for (const name of Object.keys(sourceMeshes)) {
  const { min, max } = new Box3().setFromObject(sourceMeshes[name]);
  console.log(name, min.toArray(), max.toArray());
}
console.log(
  output,
  length,
  'compressed geometry bytes',
  [sourceTriangles, exportedTriangles],
  'unique mesh triangles before and after',
);
const creditText = Array.from(ldrawCredits)
  .sort(([a], [b]) => a.localeCompare(b, 'en'))
  .map(
    ([file, [author, license]]) =>
      file.replaceAll(path.sep, '/') + ' | ' + author + ' | ' + license,
  )
  .join('\n');
if (creditOutput) await writeFile(creditOutput, creditText + '\n');
