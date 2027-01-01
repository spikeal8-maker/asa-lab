import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { attachWarehouseLift } from './studio-warehouse-lift';
import { attachFittings, roverBalance, type Fitting } from './studio-fittings';
import { disposeStudioModel } from './studio-model-resources';
import * as studio from './assets/studio-constructor/native.js';
import geometryUrl from './assets/studio-constructor/geometry.bin.gz?url';

export type StudioRoverPreset = 'user' | 'round';
export type StudioRoverSettings = NonNullable<
  NonNullable<StudioAssemblyDocument['rovers']>['user']
>;
export type StudioRoverPlacement = NonNullable<StudioRoverSettings['placements']>[string];

function configuration(id: StudioRoverPreset, settings?: StudioRoverSettings) {
  const base = studio.robotPresetConfig(id);
  return studio.normalizeRobot({
    ...base,
    ...settings,
    parts: { ...base.parts, ...settings?.parts, ...(settings?.liftKit ? { servo: null } : {}) },
    placements: { ...settings?.placements },
  });
}
export function roverInspector(id: StudioRoverPreset, settings?: StudioRoverSettings) {
  const config = configuration(id, settings);
  const { stability } = roverBalance(
    config,
    settings?.fittings,
    settings?.liftKit ? id : undefined,
  );
  const slots = Object.entries(studio.SLOT_LABELS).map(([id, label]) => ({
    id,
    label,
    installed: config.parts[id] ?? null,
    choices: Object.values(studio.PART_CATALOG)
      .filter((part) => part.slots.includes(id))
      .map((part) => ({
        id: part.id,
        label: part.label,
        category: part.category,
        spec: part.spec ?? '',
        hidden: !!(part.hidden || part.retired || part.legacyOnly || part.visible === false),
        description: part.description ?? '',
        ...studio.getInstallationCompatibility(config, part, id),
      })),
  }));
  return {
    slots,
    massKg: stability.totalMass,
    center: stability.center,
    stability,
    pusher: studio.getRobotPusherPose(config),
    pusherExtended: studio.getRobotPusherPose(config, 90),
    issues: [...studio.getAssemblyIssues(config), ...studio.getStandardCompatibilityIssues(config)],
    placement(slot: string) {
      if (!config.parts[slot]) return null;
      const options = studio.getRobotPlacementOptions(config, slot);
      if (!options) return null;
      const pose = studio.resolvedPlacement(config, slot);
      if (!pose) return null;
      const { x, z, rotation, deck, offsetY } = pose;
      return { ...options, selected: { x, y: offsetY, z, rotation, deck } };
    },
  };
}
let geometryReady: Promise<void> | undefined;
async function loadGeometry() {
  const response = await fetch(geometryUrl);
  if (!response.ok || !response.body)
    throw new Error('Не удалось загрузить геометрию конструктора.');
  const data = await response.arrayBuffer();
  const header = new Uint8Array(data, 0, Math.min(2, data.byteLength));
  // Vite may serve the asset as HTTP gzip, which fetch already decompresses.
  let bytes = data;
  if (header[0] === 0x1f && header[1] === 0x8b) {
    const stream = new Response(data).body!.pipeThrough(new DecompressionStream('gzip'));
    bytes = await new Response(stream).arrayBuffer();
  }
  // The byte offsets baked into native.js refer to this exact pack. A captive
  // portal's HTML response or truncated pack must not poison subsequent retries.
  if (bytes.byteLength !== 14_197_332) throw new Error('Повреждены данные деталей робота.');
  studio.setGeometryBuffer(bytes);
}
export function warmRoverGeometry() {
  return (geometryReady ??= loadGeometry().catch((error: unknown) => {
    geometryReady = undefined;
    throw error;
  }));
}
type Batch = { geometries: THREE.BufferGeometry[]; material: THREE.Material; order: number };

/** Bake component meshes in their own mounting frames. The editor keeps a movable,
 * selectable slot for every physical part and the field keeps the two wheel pivots. */
function batchPart(part: THREE.Group, slot: string) {
  const groups = new Map<THREE.Group, Map<string, Batch>>();
  const originals = new Set<THREE.Material>();
  const originalGeometry = new Set<THREE.BufferGeometry>();
  const spin =
    slot === 'servo'
      ? part.getObjectByName('servo-hinge')
      : slot === 'wheelLeft' || slot === 'wheelRight'
        ? part.getObjectByName('spin')
        : undefined;
  const wheel = spin ? new THREE.Group() : undefined;
  const inversePart = part.matrixWorld.clone().invert();
  const inverseSpin = spin?.matrixWorld.clone().invert();
  if (wheel && spin) {
    wheel.name = spin.name;
    new THREE.Matrix4()
      .multiplyMatrices(inversePart, spin.matrixWorld)
      .decompose(wheel.position, wheel.quaternion, wheel.scale);
  }
  part.traverseVisible((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const source = node.material;
    if (Array.isArray(source)) throw new Error('Неизвестный материал сборки.');
    originals.add(source);
    originalGeometry.add(node.geometry);
    let ancestor: THREE.Object3D | null = node;
    while (ancestor && ancestor !== spin) ancestor = ancestor.parent;
    const rotating = !!spin && ancestor === spin;
    const target = rotating ? wheel! : part;
    const geometry = node.geometry.clone();
    const transform = new THREE.Matrix4().multiplyMatrices(
      rotating ? inverseSpin! : inversePart,
      node.matrixWorld,
    );
    geometry.applyMatrix4(transform);
    if (!geometry.index)
      geometry.setIndex(
        Array.from({ length: geometry.getAttribute('position').count }, (_, i) => i),
      );
    // Three reverses front faces for mirrored object matrices. After baking that
    // reflection into the positions, preserve the original winding explicitly.
    if (transform.determinant() < 0) {
      const indices = geometry.index!;
      for (let i = 0; i < indices.count; i += 3) {
        const second = indices.getX(i + 1);
        indices.setX(i + 1, indices.getX(i + 2));
        indices.setX(i + 2, second);
      }
    }
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    const material = source as THREE.MeshStandardMaterial;
    const textured = !!material.map;
    for (const name of Object.keys(geometry.attributes))
      if (!['position', 'normal', 'color', ...(textured ? ['uv'] : [])].includes(name))
        geometry.deleteAttribute(name);
    const oldColor = geometry.getAttribute('color');
    const count = geometry.getAttribute('position').count,
      colors = new Float32Array(count * 3);
    const tint = new THREE.Color();
    for (let i = 0; i < count; i++) {
      tint.copy(material.color);
      if (material.vertexColors && oldColor)
        tint.multiply(new THREE.Color(oldColor.getX(i), oldColor.getY(i), oldColor.getZ(i)));
      tint.toArray(colors, 3 * i);
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const key = [
      material.type,
      material.side,
      material.transparent,
      material.opacity,
      material.roughness,
      material.metalness,
      material.map?.uuid,
      material.depthWrite,
      material.polygonOffset,
      material.polygonOffsetFactor,
      node.renderOrder,
      node.userData.noFeatureEdges,
      material.emissive?.getHex(),
      material.emissiveIntensity,
      material.flatShading,
    ].join(':');
    let materials = groups.get(target);
    if (!materials) {
      materials = new Map();
      groups.set(target, materials);
    }
    let batch = materials.get(key);
    if (!batch) {
      const copy = material.clone();
      copy.vertexColors = true;
      copy.color.set(0xffffff);
      batch = { geometries: [], material: copy, order: node.renderOrder };
      materials.set(key, batch);
    }
    batch.geometries.push(geometry);
  });
  part.clear();
  if (wheel) part.add(wheel);
  for (const [group, materials] of groups)
    for (const batch of materials.values()) {
      const geometry = mergeGeometries(batch.geometries);
      if (!geometry) throw new Error('Не удалось объединить геометрию сборки.');
      const mesh = new THREE.Mesh(geometry, batch.material);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.renderOrder = batch.order;
      mesh.userData.selection = { kind: 'part', id: slot };
      if ((batch.material as THREE.MeshStandardMaterial).map) mesh.userData.noFeatureEdges = true;
      group.add(mesh);
      for (const temporary of batch.geometries) temporary.dispose();
    }
  for (const geometry of originalGeometry) geometry.dispose();
  for (const material of originals) material.dispose();
}

async function assembled(id: StudioRoverPreset, settings?: StudioRoverSettings) {
  await warmRoverGeometry();
  const config = configuration(id, { ...settings, explode: 0 });
  const model = studio.createRobotModel(config);
  model.update({ robot: config }, false);
  model.group.updateMatrixWorld(true);
  for (const [slot, part] of model.parts) batchPart(part, slot);
  attachFittings(model.group, model.parts, settings?.fittings ?? []);
  if (settings?.liftKit) attachWarehouseLift(id, model.group, model.parts);
  return { model, config };
}

export function addInk(part: THREE.Group) {
  studio.addModelEdges(part);
  part.traverse((line) => {
    if (
      line instanceof THREE.LineSegments &&
      line.userData.featureEdges &&
      line.material instanceof THREE.LineBasicMaterial
    ) {
      line.material.color.setHex(0x101722);
      line.material.opacity = 0.94;
    }
  });
}

export async function createStudioRover(
  id: StudioRoverPreset,
  settings?: StudioRoverSettings,
  progressive = false,
) {
  const { model, config } = await assembled(id, settings);
  const isFastener = (slot: string) => slot.startsWith('m3-');
  const pending = Array.from(model.parts)
    .filter(([slot]) => !isFastener(slot))
    .map(([, part]) => part);
  let previousFittings = JSON.stringify(settings?.fittings ?? []);
  const outlineFittings = () => {
    for (const [slot, part] of model.parts) if (isFastener(slot)) addInk(part);
  };
  if (settings?.fittings?.length) outlineFittings();
  // Only the fastener meshes change when placing or moving an M3. They have their
  // own materials and may share geometry within a single set, never with the chassis.
  function updateFittings(items: readonly Fitting[]) {
    const key = JSON.stringify(items);
    if (previousFittings === key) return false;
    const retired = new THREE.Group();
    for (const [slot, part] of model.parts) {
      if (!isFastener(slot)) continue;
      model.parts.delete(slot);
      retired.add(part);
    }
    if (retired.children.length) disposeStudioModel(retired);
    // Measure the deck at rest, even if the inspector has an exploded view.
    model.update({ robot: config }, false);
    attachFittings(model.group, model.parts, items);
    outlineFittings();
    previousFittings = key;
    center = roverBalance(config, items, settings?.liftKit ? id : undefined).stability.center;
    updateGravity();
    return true;
  }
  const total = pending.length;
  // Keep the first geometry interactive while expensive silhouette topology is built.
  function addContours(budget: number) {
    const deadline = performance.now() + budget;
    while (pending.length) {
      addInk(pending.shift()!);
      if (performance.now() >= deadline) break;
    }
    return { done: total - pending.length, total };
  }
  if (!progressive) addContours(Infinity);
  const { stability } = roverBalance(
    config,
    settings?.fittings,
    settings?.liftKit ? id : undefined,
  );
  let center = stability.center;
  const marker = model.group.getObjectByName('estimated-centre-of-mass');
  const projection = model.group.children.find(
    (part) =>
      part instanceof THREE.Mesh &&
      part.geometry instanceof THREE.RingGeometry &&
      part.renderOrder === 50,
  );
  let updateGravity = () => {};
  const contacts = stability.contacts.map(({ x, z }) => new THREE.Vector3(x, 0.0025, z));
  const balance = new THREE.Group();
  balance.name = 'studio-support-triangle';
  balance.visible = false;
  if (contacts.length === 3) {
    const triangleGeometry = new THREE.BufferGeometry().setFromPoints(contacts);
    const triangle = new THREE.LineLoop(
      triangleGeometry,
      new THREE.LineBasicMaterial({
        color: '#237c6d',
        depthTest: false,
        transparent: true,
        opacity: 0.85,
      }),
    );
    triangle.renderOrder = 49;
    const contactMarkers = new THREE.Points(
      triangleGeometry,
      new THREE.PointsMaterial({
        color: '#237c6d',
        size: 5,
        sizeAttenuation: false,
        depthTest: false,
      }),
    );
    contactMarkers.renderOrder = 50;
    balance.add(triangle, contactMarkers);
    const gravity = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({
        color: '#ed9b3c',
        dashSize: 0.003,
        gapSize: 0.002,
        depthTest: false,
      }),
    );
    updateGravity = () => {
      const { x, y, z } = center;
      gravity.geometry.setFromPoints([new THREE.Vector3(x, 0.0025, z), new THREE.Vector3(x, y, z)]);
      gravity.geometry.computeBoundingSphere();
      gravity.computeLineDistances();
    };
    updateGravity();
    gravity.renderOrder = 49;
    balance.add(gravity);
  }
  model.group.add(balance);
  return {
    group: model.group,
    parts: model.parts,
    addContours,
    updateFittings,
    hasSupportTriangle: contacts.length === 3,
    update(
      explode: number,
      selected: string | undefined,
      centerMass: boolean,
      servoAngle?: number,
    ) {
      balance.visible = centerMass && explode < 0.01 && contacts.length === 3;
      model.update(
        {
          robot: { ...config, explode, ...(servoAngle === undefined ? {} : { servoAngle }) },
          selected: selected ? { kind: 'part', id: selected } : null,
          view: { centerMass },
        },
        true,
      );
      if (centerMass) {
        marker?.position.set(center.x, center.y, center.z);
        projection?.position.set(center.x, 0.002, center.z);
      }
    },
    spinWheels(left: number, right: number) {
      const leftWheel = model.parts.get('wheelLeft')?.getObjectByName('spin');
      const rightWheel = model.parts.get('wheelRight')?.getObjectByName('spin');
      if (leftWheel) leftWheel.rotation.x = -left;
      if (rightWheel) rightWheel.rotation.x = -right;
    },
    outline(camera: THREE.Camera) {
      for (const part of model.parts.values()) studio.updateModelEdges(part, camera);
    },
  };
}

/** A fully assembled Y-up asset. Dimensions are metres and the front is −Z.
 * The caller owns the returned geometry, textures and materials. */
export async function bakeStudioRover(id: StudioRoverPreset, settings?: StudioRoverSettings) {
  const { model } = await assembled(id, settings);
  const parts = new Set<THREE.Object3D>(model.parts.values());
  for (const child of [...model.group.children]) {
    if (parts.has(child)) continue;
    child.removeFromParent();
    child.traverse((node) => {
      if (node instanceof THREE.Mesh || node instanceof THREE.Line) {
        node.geometry.dispose();
        for (const material of Array.isArray(node.material) ? node.material : [node.material])
          material.dispose();
      }
    });
  }
  // Baked field assets have no per-frame silhouette updater. Keep their creases
  // in local space, including the wheel pivots, and out of object picking.
  const meshes: THREE.Mesh[] = [];
  model.group.traverse((node) => {
    if (
      node instanceof THREE.Mesh &&
      !node.userData.noFeatureEdges &&
      !(node instanceof THREE.InstancedMesh)
    )
      meshes.push(node);
  });
  const ink = new THREE.LineBasicMaterial({
    color: 0x101722,
    toneMapped: false,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  for (const mesh of meshes) {
    const outline = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 37), ink);
    outline.name = 'studio-cad-edges';
    outline.raycast = () => {};
    mesh.add(outline);
  }
  model.group.name = id;
  return model.group;
}

export async function createStudioPart(id: string) {
  const part = studio.PART_CATALOG[id];
  if (!part) return null;
  await warmRoverGeometry();
  const model = studio.buildComponentModel(part);
  model.updateMatrixWorld(true);
  batchPart(model, id);
  addInk(model);
  return model;
}

export const outlineStudioPart = studio.updateModelEdges;
