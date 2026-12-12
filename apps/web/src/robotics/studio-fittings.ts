import * as THREE from 'three';
import type { StudioRoverSettings } from './studio-rover';
export type Fitting = NonNullable<StudioRoverSettings['fittings']>[number];

export const fittingLabels: Record<Fitting['type'], string> = {
  screw8: 'Винт M3×8',
  screw30: 'Винт M3×30',
  nut: 'Гайка M3',
  spacer30: 'Стойка M3×30',
};
// The mounting plane is the underside of the head, nut or spacer.
export const fittingDimensions = {
  screw8: { height: 3, shaft: 8 },
  screw30: { height: 3, shaft: 30 },
  nut: { height: 2.4, shaft: 0 },
  spacer30: { height: 30, shaft: 0 },
} as const;

// Display geometry in millimetres. Threads are represented by a smooth bore.
function hexagon(radius: number) {
  return Array.from(
    { length: 6 },
    (_, i) =>
      new THREE.Vector2(Math.cos((i * Math.PI) / 3) * radius, Math.sin((i * Math.PI) / 3) * radius),
  );
}
function makeGeometry(type: Fitting['type']) {
  const { height: depth, shaft: length } = fittingDimensions[type];
  const screw = length > 0;
  const outer = new THREE.Shape(
    screw ? undefined : hexagon((type === 'nut' ? 5.5 : 5) / Math.sqrt(3)),
  );
  if (screw) outer.absarc(0, 0, 2.75, 0, 2 * Math.PI, false);
  const hole = new THREE.Path(screw ? hexagon(2.5 / Math.sqrt(3)) : undefined);
  if (!screw) hole.absarc(0, 0, 1.5, 0, Math.PI * 2, true);
  outer.holes.push(hole);
  const body = new THREE.ExtrudeGeometry(outer, { depth, bevelEnabled: false, curveSegments: 12 });
  body.rotateX(-Math.PI / 2);
  if (!screw) return [body];
  const shaft = new THREE.CylinderGeometry(1.5, 1.5, length + 1.6, 20);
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
      color: type === 'spacer30' ? 0xc5934a : 0x9caab9,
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
