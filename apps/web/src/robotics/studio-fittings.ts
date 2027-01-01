import { warehouseParts, liftTravel } from '@asa-lab/robotics/document';
import * as THREE from 'three';
import * as studio from './assets/studio-constructor/native.js';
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

// The shaft overlaps the head only inside the base of its hex socket.
// Disjoint slices keep its mass independent of the number of collision shapes.
const socketRadius = 2.5 / Math.sqrt(3);
const socketFloor = 1.6;
const hexArea = (radius: number) => 1.5 * Math.sqrt(3) * radius ** 2;
const circleArea = (radius: number) => Math.PI * radius ** 2;

type CatalogueMass = { slot: string; x: number; y: number; z: number; mass: number };
type Stability = ReturnType<typeof studio.getRobotStability> & {
  parts: CatalogueMass[];
  edges: { from: string; to: string; inward: { x: number; z: number }; margin: number }[];
};

function fittingMass(fitting: Fitting, deck: number) {
  const part = fittingDimensions[fitting.type];
  const { shaft, shaftRadius, radius, height, shape, bore } = part;
  // Catalogue estimates in kg/m³ for brass spacers and steel fasteners.
  const density = part.kind === 'spacer' ? 8500 : 7850;
  const area = (shape === 'hex' ? hexArea(radius) : circleArea(radius)) - circleArea(bore);
  const socket = shaft ? hexArea(socketRadius) * (height - socketFloor) : 0;
  const rod = circleArea(shaftRadius) * shaft;
  const volume = area * height + rod - socket;
  const centerY =
    (area * height ** 2 - rod * shaft - socket * (height + socketFloor)) / (2 * volume);
  const mount = deck + fitting.y / 1000;
  return {
    slot: fitting.id,
    type: fitting.type,
    mount,
    x: fitting.x / 1000,
    y: mount + centerY / 1000,
    z: fitting.z / 1000,
    mass: volume * density * 1e-9,
  };
}

// The native catalogue includes factory fasteners only. Keep the inspector and
// the dynamics on the same mass centre even before the meshes are available.
export function roverBalance(
  config: studio.RoverConfig,
  items: readonly Fitting[] = [],
  lift?: 'user' | 'round',
) {
  const original = studio.getRobotStability(config) as Stability;
  const plate = original.parts.find((part) => part.slot === 'chassis');
  const key = config.parts.chassis;
  const thickness = key && studio.PART_CATALOG[key]?.height;
  if ((!items.length && !lift) || !plate || !thickness)
    return { stability: original, fittings: [] };
  const deck = plate.y + thickness / 2;
  const fittings = items.map((item) => fittingMass(item, deck));
  const center = { ...original.center };
  let totalMass = original.totalMass;
  const wheels = (original.contacts as readonly { slot: string; x: number; z: number }[]).filter(
    (p) => p.slot === 'wheelLeft' || p.slot === 'wheelRight',
  );
  const added =
    lift && wheels.length === 2
      ? warehouseParts(lift, !!config.parts.topPlate).map((p) => ({
          x: (wheels[0]!.x + wheels[1]!.x) / 2 - p.y,
          z: (wheels[0]!.z + wheels[1]!.z) / 2 - p.x,
          y: p.z + (p.moving ? liftTravel(105) : 0),
          mass: p.mass,
        }))
      : [];
  for (const fitting of [...fittings, ...added]) {
    totalMass += fitting.mass;
    for (const dim of ['x', 'y', 'z'] as const)
      center[dim] += ((fitting[dim] - center[dim]) * fitting.mass) / totalMass;
  }
  // Fasteners shift the centre, not the support polygon. Project that
  // displacement onto the original inward normals in the Studio CAD frame.
  const dx = center.x - original.center.x;
  const dz = center.z - original.center.z;
  const edges = original.edges.map((edge) => ({
    ...edge,
    margin: edge.margin + dx * edge.inward.x + dz * edge.inward.z,
  }));
  const [a, b, c] = original.contacts;
  const complete =
    a &&
    b &&
    c &&
    edges.length === 3 &&
    Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)) > 2e-9;
  const minimumMargin = complete ? Math.min(...edges.map((edge) => edge.margin)) : 0;
  const inside = !!complete && minimumMargin >= 0;
  function critical(x: number, z: number) {
    if (!inside) return 0;
    let distance = Infinity;
    for (const edge of edges) {
      const rate = x * edge.inward.x + z * edge.inward.z;
      if (rate < -1e-10) distance = Math.min(distance, edge.margin / -rate);
    }
    return (Math.atan2(distance, Math.max(center.y, 1e-6)) * 180) / Math.PI;
  }
  return {
    stability: {
      ...original,
      totalMass,
      center,
      edges,
      minimumMargin,
      inside,
      criticalSlope: {
        front: critical(0, -1),
        rear: critical(0, 1),
        left: critical(-1, 0),
        right: critical(1, 0),
      },
    },
    fittings,
  };
}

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
  const hole = new THREE.Path(isScrew ? hexagon(socketRadius) : undefined);
  if (!isScrew) hole.absarc(0, 0, bore, 0, Math.PI * 2, true);
  outer.holes.push(hole);
  const body = new THREE.ExtrudeGeometry(outer, { depth, bevelEnabled: false, curveSegments: 12 });
  body.rotateX(-Math.PI / 2);
  if (!isScrew) return [body];
  const shaft = new THREE.CylinderGeometry(shaftRadius, shaftRadius, length + socketFloor, 20);
  shaft.translate(0, (socketFloor - length) / 2, 0);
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
