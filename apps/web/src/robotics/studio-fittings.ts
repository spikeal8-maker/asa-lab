import * as THREE from 'three';
import type { StudioRoverSettings } from './studio-rover';
export type Fitting = NonNullable<StudioRoverSettings['fittings']>[number];

// Dimensions in mm. The mounting plane is the underside of the head or ring.
// Radius is measured to the corners for hexagonal parts, bore is an inner radius.
interface FittingProfile {
  kind: 'screw' | 'spacer' | 'washer' | 'nut';
  shape: 'circle' | 'hex';
  height: number;
  radius: number;
  bore: number;
  shaft: number;
  shaftRadius: number;
  label: string;
}
const screw = (shaft: number) =>
  ({
    kind: 'screw',
    shape: 'circle',
    height: 3,
    radius: 2.75,
    bore: 0,
    shaft,
    shaftRadius: 1.5,
    label: 'Винт M3×' + shaft,
  }) as const;
const spacer = (height: number) =>
  ({
    kind: 'spacer',
    shape: 'hex',
    height,
    radius: 5 / Math.sqrt(3),
    bore: 1.5,
    shaft: 0,
    shaftRadius: 0,
    label: 'Стойка M3×' + height,
  }) as const;

export const fittingDimensions = {
  screw8: screw(8),
  screw12: screw(12),
  screw16: screw(16),
  screw20: screw(20),
  screw30: screw(30),
  nut: {
    kind: 'nut',
    shape: 'hex',
    height: 2.4,
    radius: 5.5 / Math.sqrt(3),
    bore: 1.5,
    shaft: 0,
    shaftRadius: 0,
    label: 'Гайка M3',
  },
  washer: {
    kind: 'washer',
    shape: 'circle',
    height: 0.5,
    radius: 3.5,
    bore: 1.6,
    shaft: 0,
    shaftRadius: 0,
    label: 'Шайба M3 · 3,2×7×0,5 мм',
  },
  spacer10: spacer(10),
  spacer20: spacer(20),
  spacer30: spacer(30),
} as const satisfies Record<Fitting['type'], FittingProfile>;

export const fittingLabels = Object.fromEntries(
  Object.entries(fittingDimensions).map(([type, profile]) => [type, profile.label]),
) as Record<Fitting['type'], string>;

// Display geometry in millimetres. Threads are represented by a smooth bore.
function hexagon(radius: number) {
  return Array.from(
    { length: 6 },
    (_, i) =>
      new THREE.Vector2(Math.cos((i * Math.PI) / 3) * radius, Math.sin((i * Math.PI) / 3) * radius),
  );
}
function makeGeometry(type: Fitting['type']) {
  const {
    height: depth,
    shaft: length,
    shape,
    radius,
    bore,
    shaftRadius,
  } = fittingDimensions[type];
  const isScrew = length > 0;
  const outer = new THREE.Shape(shape === 'hex' ? hexagon(radius) : undefined);
  if (shape === 'circle') outer.absarc(0, 0, radius, 0, 2 * Math.PI, false);
  const hole = new THREE.Path(isScrew ? hexagon(2.5 / Math.sqrt(3)) : undefined);
  if (!isScrew) hole.absarc(0, 0, bore, 0, Math.PI * 2, true);
  outer.holes.push(hole);
  const body = new THREE.ExtrudeGeometry(outer, { depth, bevelEnabled: false, curveSegments: 12 });
  body.rotateX(-Math.PI / 2);
  if (!isScrew) return [body];
  const shaft = new THREE.CylinderGeometry(shaftRadius, shaftRadius, length + 1.6, 20);
  shaft.translate(0, 0.8 - length / 2, 0);
  return [body, shaft];
}

// Each design owns its meshes. Instances of the same type share their geometry
// inside this design only. Both disposal paths already de-duplicate resources.
export function attachFittings(
  group: THREE.Group,
  parts: Map<string, THREE.Group>,
  fittings: readonly Fitting[],
) {
  const chassis = parts.get('chassis');
  if (!chassis || !fittings.length) return;
  const deck = new THREE.Box3().setFromObject(chassis).max.y;
  if (!Number.isFinite(deck)) return;
  const templates = new Map<Fitting['type'], THREE.BufferGeometry[]>();
  for (const fitting of fittings) {
    const { id, type, x, y, z } = fitting;
    const geometries = templates.get(type) ?? makeGeometry(type);
    templates.set(type, geometries);
    const metal = new THREE.MeshStandardMaterial({
      color: fittingDimensions[type].kind === 'spacer' ? 0xc5934a : 0x9caab9,
      metalness: 0.62,
      roughness: 0.36,
    });
    const part = new THREE.Group();
    part.name = id;
    part.position.set(x / 1000, deck + y / 1000, z / 1000);
    part.userData.slot = id;
    part.userData.base = part.position.clone();
    part.userData.explode = new THREE.Vector3(0, 0.09, 0);
    part.userData.minimumLocalY = -fittingDimensions[type].shaft / 1000;
    for (const geometry of geometries) {
      const mesh = new THREE.Mesh(geometry, metal);
      mesh.scale.setScalar(0.001);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData.selection = { kind: 'part', id };
      part.add(mesh);
    }
    parts.set(id, part);
    group.add(part);
  }
  group.updateMatrixWorld(true);
}
