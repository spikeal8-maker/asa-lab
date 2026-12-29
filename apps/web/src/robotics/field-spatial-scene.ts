import { fieldInkGeometry, inkRuns } from './studio-field-ink';
import type { FieldResize } from './studio-field-handles';
import { studioLineProbe } from './studio-line-probe';
import { rangeHardware } from './studio-sensors';
import { rearLineCount, rangeSockets, socketReading } from '@asa-lab/robotics/document';
import type { RoboticsWorldDocument } from '@asa-lab/robotics/world-document';
import { ballChannel, studioSurface, tennisNap } from './studio-surfaces';
import { addModelEdges, updateModelEdges } from './assets/studio-constructor/native.js';
import { studioRenderer, StudioCpuRenderer, contextLost } from './studio-3d-renderer';
import {
  attachStudioRobotModel,
  disposeStudioRobotModel,
  readStudioRobotFit,
  updateStudioRobotPose,
  updateStudioRobotWheels,
} from './studio-robot-model';
import * as THREE from 'three';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import {
  markObstacles,
  strokeBatches,
  terrainHeight,
  terrainFrame,
  roadFrame,
  terrainHull,
  terrainBottom,
  bodyRotation,
  bodyTransform,
  archSideWidth,
  type RoboticsObjectAppearance,
  createRoboticsWorldDocument,
  extendRoboticsWorld,
  type RoboticsFloorMark,
  type RoboticsPoint,
} from '@asa-lab/robotics/world-document';
import {
  createRoboticsTileStamp,
  type RoboticsTileStampKind,
} from '@asa-lab/robotics/world-authoring';
import {
  FIELD_CATALOG,
  buildCatalogBall,
  buildCatalogBody,
  buildCatalogWall,
} from './field-object-presets';
import type {
  RoboticsBall,
  RoboticsBody,
  RoboticsObjectKey,
  RoboticsRectObstacle,
} from '@asa-lab/robotics/world-document';
import { projectedHull, type RoboticsFieldGeometry } from './RobotField';
import type { RoboticsDistanceMeasurement, RoboticsWorldState } from './world';

const GROUND = 0.002;
const START_SIZE = 0.3;
const TRAIL_CAPACITY = 800;
const BODY_Z = new THREE.Vector3(0, 0, 1);
// Up to 640 segments must all remain between background images and labels.
const MARK_ORDER = 10;
const markOrder = (index: number) => MARK_ORDER + index / 10;
const DECORATION_ORDER = 100;
const START_ORDER = 200;
export const SPATIAL_FIELD_BACKGROUND = 0xeceff4;

function metal(
  color: THREE.ColorRepresentation,
  roughness: number,
  metalness = 0,
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

// CylinderGeometry is Y-up. The field itself always keeps the canonical X/Y ground, Z-up axes.
function uprightCylinder(radius: number, height: number, segments = 32): THREE.CylinderGeometry {
  return new THREE.CylinderGeometry(radius, radius, height, segments).rotateX(Math.PI / 2);
}

function rim(radius: number, tube: number): THREE.TorusGeometry {
  return new THREE.TorusGeometry(radius, tube, 6, 32);
}

function addMesh(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material | THREE.Material[],
  x = 0,
  y = 0,
  z = 0,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

// Hard edges stay one screen pixel at any zoom and never intercept picking.
function accentEdges(root: THREE.Object3D) {
  root.traverse((mesh) => {
    if (
      !(mesh instanceof THREE.Mesh) ||
      !(
        mesh.geometry instanceof THREE.BoxGeometry || mesh.geometry instanceof THREE.ExtrudeGeometry
      )
    )
      return;
    const lines = new THREE.LineSegments(
      new THREE.EdgesGeometry(mesh.geometry, 30),
      new THREE.LineBasicMaterial({
        color: 0x131821,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
    );
    lines.name = 'studio-field-edges';
    lines.raycast = () => {};
    mesh.add(lines);
  });
}
function addGroundLines(
  parent: THREE.Object3D,
  width: number,
  height: number,
  step: number,
  material: THREE.LineBasicMaterial,
  z: number,
  round = false,
): void {
  const positions: number[] = [];
  for (let column = 1; column * step < width; column++) {
    const x = column * step;
    const margin = round ? height / 2 - Math.sqrt(x * (width - x)) : 0;
    positions.push(x, margin, z, x, height - margin, z);
  }
  for (let row = 1; row * step < height; row++) {
    const y = row * step;
    const margin = round ? width / 2 - Math.sqrt(y * (height - y)) : 0;
    positions.push(margin, y, z, width - margin, y, z);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  parent.add(new THREE.LineSegments(geometry, material));
}

function strokeGeometry(
  mark: Exclude<RoboticsFloorMark, { kind: 'area' }>,
  walls: readonly RoboticsRectObstacle[] = [],
  tail: readonly RoboticsPoint[] = [],
): THREE.BufferGeometry {
  return fieldInkGeometry(
    mark.kind === 'line'
      ? [
          new THREE.Vector2(mark.start.xMeters, mark.start.yMeters),
          new THREE.Vector2(mark.end.xMeters, mark.end.yMeters),
          ...tail.map((p) => new THREE.Vector2(p.xMeters, p.yMeters)),
        ]
      : new THREE.QuadraticBezierCurve(
          new THREE.Vector2(mark.start.xMeters, mark.start.yMeters),
          new THREE.Vector2(mark.control.xMeters, mark.control.yMeters),
          new THREE.Vector2(mark.end.xMeters, mark.end.yMeters),
        ).getPoints(32),
    mark.widthMeters,
    GROUND,
    markObstacles(walls, mark),
    {
      round: !mark.tileWidthMeters && !mark.backingMeters && mark.label !== 'Плитка трассы',
      clipToSurface: !!mark.surfaceId,
    },
  );
}

function textTexture(text: string, color: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = color;
    context.font = '700 176px system-ui, sans-serif';
    context.textBaseline = 'middle';
    context.textAlign = 'center';
    context.fillText(text, 512, 128, 980);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function createDecorations(
  parent: THREE.Group,
  visuals: NonNullable<RoboticsFieldGeometry['field']['visuals']>,
  addPickable: (key: RoboticsObjectKey, object: THREE.Object3D) => void,
  invalidate: () => void,
  clippingPlanes: THREE.Plane[],
): () => void {
  const loading: HTMLImageElement[] = [];
  for (const [index, visual] of visuals.entries()) {
    const { widthMeters: width, heightMeters: height } = visual;
    const key: RoboticsObjectKey = `decoration:${visual.id}`;
    const group = new THREE.Group();
    group.position.set(
      visual.xMeters + width / 2,
      visual.yMeters + height / 2,
      visual.kind === 'image' ? GROUND * 0.45 : GROUND * 1.5,
    );
    group.rotation.z = visual.rotationRadians ?? 0;
    parent.add(group);
    if (visual.kind === 'text' || visual.kind === 'image') {
      let map: THREE.Texture;
      if (visual.kind === 'text') {
        map = textTexture(visual.text ?? '', visual.strokeColor);
      } else {
        if (!visual.imageData || !/^data:image\/(png|jpeg|webp);base64,/.test(visual.imageData)) {
          parent.remove(group);
          continue;
        }
        const image = new Image();
        map = new THREE.Texture(image);
        map.colorSpace = THREE.SRGBColorSpace;
        map.anisotropy = 8;
        const texture = map;
        image.onload = () => {
          texture.needsUpdate = true;
          invalidate();
        };
        image.src = visual.imageData;
        loading.push(image);
      }
      const item = addMesh(
        group,
        new THREE.PlaneGeometry(width, height),
        new THREE.MeshBasicMaterial({
          map,
          transparent: true,
          opacity: visual.kind === 'image' ? (visual.imageOpacity ?? 1) : 1,
          depthWrite: false,
          clippingPlanes,
        }),
      );
      item.renderOrder = visual.kind === 'image' ? index / 100 + 1 : DECORATION_ORDER + index * 2;
    } else {
      const circle = visual.kind === 'circle';
      const bounds = circle
        ? new THREE.CircleGeometry(width / 2, 36)
        : new THREE.PlaneGeometry(width, height);
      const fill = new THREE.MeshBasicMaterial({
        color: visual.fillColor,
        transparent: true,
        opacity: visual.fillEnabled ? 1 : 0,
        depthWrite: false,
        clippingPlanes,
      });
      addMesh(group, bounds, fill).renderOrder = DECORATION_ORDER + index * 2;
      const outline = new THREE.EdgesGeometry(bounds);
      const line = new THREE.LineSegments(
        outline,
        new THREE.LineBasicMaterial({
          color: visual.strokeColor,
          transparent: true,
          depthWrite: false,
          clippingPlanes,
        }),
      );
      line.renderOrder = DECORATION_ORDER + index * 2 + 1;
      group.add(line);
    }
    addPickable(key, group);
  }
  return () => {
    for (const image of loading) image.onload = null;
  };
}

export function createRobotVisual(
  robot: RoboticsFieldGeometry['robot'],
  invalidate: () => void = () => {},
  roundRobot = false,
  assembly?: StudioAssemblyDocument,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'robot';
  if (assembly) {
    attachStudioRobotModel(group, robot, invalidate, roundRobot, assembly);
    return group;
  }
  const length = robot.bodyLengthMeters;
  const width = robot.bodyWidthMeters;
  const wheelRadius = robot.wheelRadiusMeters;
  const track = robot.wheelTrackMeters;
  const tyreWidth = robot.wheelWidthMeters;
  const deckZ = wheelRadius * 1.55;
  const deckThickness = Math.min(0.009, wheelRadius * 0.35);
  const shellHeight = Math.min(0.035, length * 0.18);
  const boardZ = deckZ + deckThickness / 2 + shellHeight + 0.004;
  const rubber = metal(0x202833, 0.95);
  const aluminium = metal(0x9db5bd, 0.32, 0.32);
  const steel = metal(0x627988, 0.43, 0.35);
  const circuit = metal(0x147c87, 0.55);
  const plastic = metal(0x28394b, 0.62);
  const wheel = new THREE.CylinderGeometry(wheelRadius, wheelRadius, tyreWidth, 24);
  const hub = new THREE.CylinderGeometry(wheelRadius * 0.53, wheelRadius * 0.53, 0.004, 20);
  const deck = addMesh(
    group,
    new THREE.BoxGeometry(length, width, deckThickness),
    aluminium,
    0,
    0,
    deckZ,
  );
  deck.name = 'visual-chassis-deck';
  addMesh(
    group,
    new THREE.BoxGeometry(length * 0.68, width * 0.7, shellHeight),
    plastic,
    -length * 0.06,
    0,
    deckZ + deckThickness / 2 + shellHeight / 2,
  );
  addMesh(
    group,
    new THREE.BoxGeometry(length * 0.36, width * 0.58, 0.008),
    circuit,
    length * 0.17,
    0,
    boardZ,
  );
  addMesh(
    group,
    new THREE.BoxGeometry(length * 0.16, width * 0.26, 0.01),
    plastic,
    length * 0.18,
    0,
    boardZ + 0.008,
  );
  for (const side of [-1, 1]) {
    const tyre = addMesh(group, wheel, rubber, 0, (side * track) / 2, wheelRadius);
    tyre.name = side === 1 ? 'visual-wheel-left' : 'visual-wheel-right';
    addMesh(group, hub, steel, 0, (side * (track + tyreWidth)) / 2, wheelRadius);
    addMesh(
      group,
      new THREE.CylinderGeometry(wheelRadius * 0.18, wheelRadius * 0.18, 0.006, 12),
      aluminium,
      0,
      side * ((track + tyreWidth) / 2 + 0.002),
      wheelRadius,
    );
  }
  const casterRadius = Math.min(wheelRadius * 0.38, width * 0.12, length * 0.06);
  const casterX = -length * 0.42;
  const caster = addMesh(
    group,
    new THREE.SphereGeometry(casterRadius, 20, 12),
    steel,
    casterX,
    0,
    casterRadius,
  );
  caster.name = 'visual-rear-caster';
  const cup = addMesh(
    group,
    new THREE.BoxGeometry(casterRadius * 1.8, casterRadius * 1.8, 0.006),
    aluminium,
    casterX,
    0,
    casterRadius * 1.9,
  );
  cup.name = 'visual-caster-cup';
  const cupTop = casterRadius * 1.9 + 0.003;
  const deckUnderside = deckZ - deckThickness / 2;
  // Slight embed at both ends keeps the actual Float32 meshes joined. The
  // bracket stays inside the existing chassis plan and is appearance only.
  const embed = Math.min(0.001, casterRadius * 0.15, deckThickness * 0.15);
  const bracket = addMesh(
    group,
    new THREE.BoxGeometry(
      casterRadius * 0.65,
      casterRadius * 0.65,
      deckUnderside - cupTop + embed * 2,
    ),
    steel,
    casterX,
    0,
    (cupTop + deckUnderside) / 2,
  );
  bracket.name = 'visual-caster-bracket';
  // Uno-like board/headers are visual detail; no hardware origin or model changes.
  for (const side of [-1, 1])
    addMesh(
      group,
      new THREE.BoxGeometry(length * 0.28, 0.004, 0.007),
      rubber,
      length * 0.17,
      side * width * 0.23,
      boardZ + 0.006,
    );
  const sensor = new THREE.Group();
  sensor.name = 'visual-hcsr04';
  sensor.position.set(robot.sensorForwardMeters, robot.sensorLateralMeters, deckZ + 0.012);
  sensor.rotation.z = robot.sensorHeadingRadians;
  group.add(sensor);
  addMesh(sensor, new THREE.BoxGeometry(0.007, 0.045, 0.019), circuit);
  const receiver = new THREE.CylinderGeometry(0.008, 0.008, 0.011, 14).rotateZ(-Math.PI / 2);
  const emitter = new THREE.CylinderGeometry(0.005, 0.005, 0.001, 12).rotateZ(-Math.PI / 2);
  for (const side of [-1, 1]) {
    addMesh(sensor, receiver, aluminium, 0.008, side * 0.012);
    addMesh(sensor, emitter, plastic, 0.014, side * 0.012);
  }
  attachStudioRobotModel(group, robot, invalidate, roundRobot);
  return group;
}

function createCan(
  radius: number,
  height: number,
  massKg: number,
  appearance?: RoboticsObjectAppearance,
): THREE.Group {
  const group = new THREE.Group();
  const shell = appearance
    ? studioSurface(appearance, 2 * Math.PI * radius, height)
    : metal(massKg > 0.2 ? 0xe5b56c : height > 0.15 ? 0x9dbacf : 0x8ec6d0, 0.38, 0.22);
  const aluminium = metal(0xd8e0e5, 0.34, 0.38);
  // Studio v29 uses a spun shell with a pressed foot and a narrowed neck.
  // Keep the millimetre details proportional on smaller, user-sized cans.
  const scale = Math.min(1, height / 0.1, radius / 0.03);
  const foot = Math.min(0.007, height * 0.08);
  const neck = Math.min(0.012, height * 0.12);
  const wire = Math.min(0.0012, radius * 0.04, height * 0.012);
  const lip = radius * 0.84;
  const profile = [
    [0, 0.001 * scale],
    [radius * 0.65, 0.001 * scale],
    [radius * 0.82, 0.0015 * scale],
    [radius * 0.87, 0.002 * scale],
    [radius * 0.9, foot * 0.48],
    [radius * 0.98, foot],
    [radius, foot * 1.5],
    [radius, height - neck],
    [radius * 0.98, height - neck * 0.7],
    [radius * 0.9, height - 0.005 * scale],
    [lip, height - 0.003 * scale],
    [lip, height - 0.002 * scale],
    [0, height - 0.002 * scale],
  ] as const;
  const body = addMesh(
    group,
    new THREE.LatheGeometry(
      profile.map(([x, y]) => new THREE.Vector2(x, y)),
      48,
    ).rotateX(Math.PI / 2),
    shell,
  );
  body.name = 'can-smooth-shell';
  body.castShadow = body.receiveShadow = true;
  for (const [r, z] of [
    [radius * 0.86, wire],
    [lip, height - wire],
  ] as const) {
    addMesh(group, new THREE.TorusGeometry(r, wire, 8, 48), aluminium, 0, 0, z).name =
      z < height / 2 ? 'can-bottom-rim' : 'can-top-rim';
  }
  addMesh(
    group,
    uprightCylinder(lip - wire, 0.0007 * scale, 48),
    aluminium,
    0,
    0,
    height - 0.0022 * scale,
  ).name = 'can-lid';
  // The scored opening is closed. Convert Studio's Y-up offsets to field Z-up.
  const score = addMesh(
    group,
    new THREE.TorusGeometry(radius * 0.17, 0.00035 * scale, 5, 28),
    metal(0x9caeb9, 0.4, 0.35),
    0,
    radius * 0.3,
    height - 0.0018 * scale,
  );
  score.scale.set(0.82, 1.3, 1);
  const tab = addMesh(
    group,
    new THREE.TorusGeometry(radius * 0.125, 0.00055 * scale, 6, 24),
    aluminium,
    0,
    -radius * 0.13,
    height - 0.0011 * scale,
  );
  tab.scale.set(0.83, 1.52, 1);
  tab.name = 'can-pull-tab';
  addMesh(
    group,
    new THREE.BoxGeometry(radius * 0.13, radius * 0.12, 0.0005 * scale),
    aluminium,
    0,
    radius * 0.045,
    height - 0.00125 * scale,
  );
  addMesh(
    group,
    uprightCylinder(radius * 0.041, 0.0007 * scale, 14),
    aluminium,
    0,
    radius * 0.055,
    height - 0.00115 * scale,
  );
  return group;
}

// The two ends of each original icosahedron edge are truncated at one third.
// Join the new corners by a short spherical arc, once per undirected edge.
function footballStitches(
  nodes: THREE.Vector3[],
  neighbours: Map<THREE.Vector3, Set<THREE.Vector3>>,
  radius: number,
) {
  const vertices: number[] = [];
  for (const [index, center] of nodes.entries()) {
    for (const other of neighbours.get(center)!) {
      if (nodes.indexOf(other) <= index) continue;
      const a = center.clone().multiplyScalar(2).add(other).normalize();
      const b = other.clone().multiplyScalar(2).add(center).normalize();
      for (let i = 0; i < 5; i++)
        for (const n of [i, i + 1]) {
          const v = a
            .clone()
            .lerp(b, n / 5)
            .normalize()
            .multiplyScalar(radius * 0.998);
          vertices.push(v.x, v.y, v.z);
        }
    }
  }
  const lines = new THREE.LineSegments(
    new THREE.BufferGeometry().setAttribute(
      'position',
      new THREE.Float32BufferAttribute(vertices, 3),
    ),
    new THREE.LineBasicMaterial({
      color: 0x3b4652,
      transparent: true,
      opacity: 0.66,
      depthWrite: false,
    }),
  );
  lines.position.z = radius;
  lines.name = 'football-seams';
  lines.raycast = () => {};
  return lines;
}

// Studio's football has the twelve pentagons of a truncated icosahedron.
// Tessellate their surface onto the same spherical envelope as the Lab ball.
function footballPatches(group: THREE.Group, radius: number): THREE.BufferGeometry {
  const ico = new THREE.IcosahedronGeometry(1, 0);
  const coords = ico.getAttribute('position');
  const nodes: THREE.Vector3[] = [];
  const neighbours = new Map<THREE.Vector3, Set<THREE.Vector3>>();
  for (let face = 0; face < coords.count; face += 3) {
    const corners = [0, 1, 2].map((index) => {
      const point = new THREE.Vector3().fromBufferAttribute(coords, face + index).normalize();
      const found = nodes.find((node) => node.distanceToSquared(point) < 1e-6);
      if (found) return found;
      nodes.push(point);
      neighbours.set(point, new Set());
      return point;
    });
    corners.forEach((center) =>
      corners.forEach((other) => {
        if (other !== center) neighbours.get(center)!.add(other);
      }),
    );
  }
  ico.dispose();
  group.add(footballStitches(nodes, neighbours, radius));
  const positions: number[] = [];
  for (const center of nodes) {
    const u = new THREE.Vector3(0, 0, 1).cross(center).normalize();
    const v = center.clone().cross(u);
    const corners = [...neighbours.get(center)!]
      .map((point) => center.clone().multiplyScalar(2).add(point).normalize())
      .sort((a, b) => Math.atan2(a.dot(v), a.dot(u)) - Math.atan2(b.dot(v), b.dot(u)));
    corners.forEach((a, index) => {
      const b = corners[(index + 1) % corners.length]!;
      const vertex = (i: number, j: number) => {
        const point = center
          .clone()
          .multiplyScalar(1 - (i + j) / 5)
          .addScaledVector(a, i / 5)
          .addScaledVector(b, j / 5)
          .normalize();
        positions.push(...point.multiplyScalar(radius).toArray());
      };
      for (let i = 0; i < 5; i++)
        for (let j = 0; j < 5 - i; j++) {
          vertex(i, j);
          vertex(i + 1, j);
          vertex(i, j + 1);
          if (i + j < 4) {
            vertex(i + 1, j);
            vertex(i + 1, j + 1);
            vertex(i, j + 1);
          }
        }
    });
  }
  const geometry = new THREE.BufferGeometry().setAttribute(
    'position',
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geometry.computeVertexNormals();
  return geometry;
}

// In the editor, pivot a sphere at its true centre so camera tracking,
// the contact disk and the shadow never orbit as the ball rolls.
function fieldBall(ball: Parameters<typeof createBall>[0]) {
  const mesh = createBall(ball);
  const r = ball.radiusMeters;
  for (const part of mesh.children) part.position.z -= r;
  return mesh;
}

function createBall({
  radiusMeters: radius,
  appearance,
}: {
  radiusMeters: number;
  appearance?: RoboticsObjectAppearance;
}): THREE.Group {
  const group = new THREE.Group();
  const tennis = appearance
    ? appearance.variantId === 'ball-tennis'
    : Math.abs(radius - 0.0335) < 0.0001;
  const pool = appearance ? appearance.material === 'plastic' : Math.abs(radius - 0.035) < 0.0001;
  const football = appearance
    ? appearance.variantId === 'ball-football-5'
    : Math.abs(radius - 0.11) < 0.0001;
  const basketball = appearance?.variantId === 'ball-basketball-7';
  const color = tennis ? 0xc2d638 : pool ? 0x4eb5cc : football ? 0xf1f1e9 : 0xe89344;
  const plain = !!appearance && !tennis && !basketball && !football;
  // The coloured panels and their seams share the physical outer diameter.
  const shellRadius = plain
    ? radius
    : radius * (football ? 0.991 : tennis || basketball ? 0.9985 : pool ? 0.997 : 0.994);
  addMesh(
    group,
    new THREE.SphereGeometry(shellRadius, 48, 32).rotateX(Math.PI / 2),
    appearance
      ? studioSurface(appearance, 2 * Math.PI * radius, Math.PI * radius)
      : metal(color, pool ? 0.4 : 0.82),
    0,
    0,
    radius,
  );
  if (plain) return group;
  if (football) {
    addMesh(group, footballPatches(group, radius), metal(0x384550, 0.81), 0, 0, radius);
    return group;
  }
  if (!tennis && !basketball) {
    const thickness = radius * (pool ? 0.006 : 0.015);
    const band = rim(radius - thickness, thickness);
    const seam = metal(pool ? 0x449eaf : 0x96502a, 0.8);
    addMesh(group, band, seam, 0, 0, radius);
    if (!pool) addMesh(group, band, seam, 0, 0, radius).rotateY(Math.PI / 2);
    return group;
  }
  if (basketball) {
    for (const axis of ['x', 'y'] as const) {
      const circle = Array.from({ length: 128 }, (_, i) => {
        const angle = (i * Math.PI) / 64;
        return new THREE.Vector3(
          axis === 'x' ? Math.cos(angle) : 0,
          axis === 'y' ? Math.cos(angle) : 0,
          Math.sin(angle),
        );
      });
      group.add(ballChannel(new THREE.CatmullRomCurve3(circle, true), radius, false));
    }
  }
  if (tennis && (!appearance || appearance.material === 'felt'))
    group.add(tennisNap(radius, appearance?.color ?? color));
  if (tennis || basketball) {
    // Studio's four tangent bows (field-appearance-v11) divide the sphere
    // into congruent panels when combined with the two basketball equators.
    const bend = 0.38;
    const norm = Math.hypot(1, bend);
    const cx = Math.SQRT1_2 / norm ** 2;
    const cz = bend * cx;
    const arcRadius = Math.sqrt(1 - 0.5 / norm ** 2);
    const end = Math.acos((-cz * norm) / arcRadius);
    const centres = [
      [cx, 0, cz],
      [0, cx, -cz],
      [-cx, 0, cz],
      [0, -cx, -cz],
    ];
    const inward = [
      [-bend / norm, 0, 1 / norm],
      [0, -bend / norm, -1 / norm],
      [bend / norm, 0, 1 / norm],
      [0, bend / norm, -1 / norm],
    ];
    const across = [
      [0, 1, 0],
      [-1, 0, 0],
      [0, -1, 0],
      [1, 0, 0],
    ];
    const points = Array.from({ length: 128 }, (_, index) => {
      const arc = Math.floor(index / 32);
      const a = ((index % 32) / 32) * 2 * end - end;
      return new THREE.Vector3()
        .fromArray(centres[arc]!)
        .addScaledVector(new THREE.Vector3().fromArray(inward[arc]!), arcRadius * Math.cos(a))
        .addScaledVector(new THREE.Vector3().fromArray(across[arc]!), arcRadius * Math.sin(a))
        .normalize();
    });
    const path = new THREE.CatmullRomCurve3(points, true);
    group.add(ballChannel(path, radius, tennis));
  }
  return group;
}

export type FieldStroke = {
  freehand?: boolean;
  points: readonly RoboticsPoint[];
  curve: boolean;
  color: string;
  width: number;
};
export type SpatialPlacement = {
  key: RoboticsObjectKey;
  valid: boolean;
} & (
  | { kind: 'wall'; object: RoboticsRectObstacle }
  | { kind: 'ball'; object: RoboticsBall }
  | { kind: 'can'; object: Extract<RoboticsBody, { kind: 'can' }> }
  | { kind: 'box'; object: Extract<RoboticsBody, { kind: 'box' }> }
);

function invertedCup(width: number, depth: number, height: number, material: THREE.Material) {
  const group = new THREE.Group();
  const radius = Math.min(depth / 2, width * 0.36);
  const x = radius - width / 2;
  addMesh(
    group,
    new THREE.CylinderGeometry(radius * 0.7, radius, height * 0.94, 40).rotateX(Math.PI / 2),
    material,
    x,
    0,
    height * 0.47,
  );
  addMesh(group, rim(radius * 0.62, 0.0025), material, x, 0, height * 0.96);
  const ear = addMesh(
    group,
    rim(radius * 0.48, 0.0038),
    material,
    x + radius * 1.14,
    0,
    height / 2,
  );
  ear.rotation.x = Math.PI / 2;
  return group;
}

function createWall(
  wall: RoboticsRectObstacle,
  material = wall.appearance
    ? studioSurface(wall.appearance, wall.widthMeters, wall.heightMeters)
    : metal(0xad7749, 0.67),
  cap = material,
): THREE.Group {
  const group = new THREE.Group();
  const type = wall.appearance?.variantId;
  const w = wall.widthMeters,
    d = wall.heightMeters,
    h = wall.verticalHeightMeters ?? 0.1;
  if (type === 'cup-support') return invertedCup(w, d, h, material);
  if (type === 'arch-garage') {
    const side = archSideWidth(w);
    const lintel = Math.min(side, h * 0.15);
    for (const sign of [-1, 1])
      addMesh(
        group,
        new THREE.BoxGeometry(side, d, h - lintel),
        material,
        (sign * (w - side)) / 2,
        0,
        (h - lintel) / 2,
      );
    addMesh(group, new THREE.BoxGeometry(w, d, lintel), material, 0, 0, h - lintel / 2);
    return group;
  }
  if (type === 'ramp-30' || type === 'hill-30') {
    const profile = new THREE.Shape();
    profile.moveTo(-d / 2, 0);
    profile.lineTo(d / 2, 0);
    profile.lineTo(type === 'hill-30' ? 0 : d / 2, h);
    profile.closePath();
    const geometry = new THREE.ExtrudeGeometry(profile, { depth: w, bevelEnabled: false });
    // Extrusion axes are local depth, elevation and width, respectively.
    geometry.applyMatrix4(
      new THREE.Matrix4().makeBasis(
        new THREE.Vector3(0, 1, 0),
        new THREE.Vector3(0, 0, 1),
        new THREE.Vector3(1, 0, 0),
      ),
    );
    addMesh(group, geometry, material, -w / 2);
    return group;
  }
  // Legacy walls have plan dimensions only. These sides are visualization geometry.
  const capHeight = 0.004;
  const bodyHeight = h - capHeight;
  addMesh(
    group,
    new THREE.BoxGeometry(wall.widthMeters, wall.heightMeters, bodyHeight),
    material,
    0,
    0,
    bodyHeight / 2,
  );
  addMesh(
    group,
    new THREE.BoxGeometry(wall.widthMeters, wall.heightMeters, capHeight),
    cap,
    0,
    0,
    bodyHeight + capHeight / 2,
  );
  return group;
}

function bookCover(variant: string, color: string, surface: THREE.Material) {
  if (typeof document === 'undefined') return surface;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 768;
  const ctx = canvas.getContext('2d');
  if (!ctx) return surface;
  const title =
    variant === 'book-ozhegov'
      ? ['СЛОВАРЬ', 'ОЖЕГОВА']
      : variant === 'book-a4'
        ? ['АЛЬБОМ']
        : variant === 'book-a5'
          ? ['УЧЕБНИК']
          : ['КНИГА'];
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 512, 768);
  ctx.fillStyle = '#00000018';
  ctx.fillRect(0, 0, 28, 768);
  ctx.strokeStyle = '#e6dcc288';
  ctx.lineWidth = 2;
  ctx.strokeRect(42, 48, 436, 672);
  ctx.fillStyle = '#f4eedf';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 48px Georgia,serif';
  title.forEach((word, i) => ctx.fillText(word, 264, 330 + (i - (title.length - 1) / 2) * 62, 400));
  ctx.strokeStyle = '#e6dcc2';
  ctx.beginPath();
  ctx.moveTo(184, 522);
  ctx.lineTo(348, 522);
  ctx.stroke();
  if (title.length > 1) {
    ctx.font = '22px Georgia,serif';
    ctx.fillText('РУССКИЙ ЯЗЫК', 264, 591, 390);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const printed = new THREE.MeshBasicMaterial({ map });
  return Array.from({ length: 6 }, (_, face) => (face === 4 ? printed : surface));
}
function createBody(
  body: NonNullable<RoboticsFieldGeometry['field']['bodies']>[number],
): THREE.Group {
  if (body.kind === 'can')
    return createCan(body.radiusMeters, body.heightMeters, body.massKg ?? 0, body.appearance);
  const item = new THREE.Group();
  if (body.appearance) {
    const surface = studioSurface(body.appearance, body.widthMeters, body.depthMeters);
    const { widthMeters: w, depthMeters: d, heightMeters: h } = body;
    if (body.appearance.variantId === 'cup-inverted') return invertedCup(w, d, h, surface);
    if (body.appearance.variantId.startsWith('book-')) {
      // Studio catalog-visual-v20, Z-up coordinates.
      const cover = Math.min(0.003, h * 0.12, w * 0.1, d * 0.08);
      const inset = Math.min(0.002, w * 0.04, d * 0.04);
      addMesh(
        item,
        new THREE.BoxGeometry(w - cover - inset, d - inset * 2, h - cover * 2),
        metal(0xffffff, 0.96),
        (cover - inset) / 2,
        0,
        h / 2,
      );
      const board = new THREE.BoxGeometry(w, d, cover);
      addMesh(item, board, surface, 0, 0, cover / 2);
      addMesh(
        item,
        board,
        bookCover(body.appearance.variantId, body.appearance.color, surface),
        0,
        0,
        h - cover / 2,
      );
      addMesh(item, new THREE.BoxGeometry(cover, d, h), surface, -w / 2 + cover / 2, 0, h / 2);
    } else {
      addMesh(item, new THREE.BoxGeometry(w, d, h), surface, 0, 0, h / 2);
    }
    return item;
  }
  const endGrain = metal(0xad7446, 0.92);
  const grain = metal(0xb98252, 0.94);
  const top = metal(0xd0a374, 0.9);
  addMesh(
    item,
    new THREE.BoxGeometry(body.widthMeters, body.depthMeters, body.heightMeters),
    [endGrain, endGrain, grain, grain, top, grain],
    0,
    0,
    body.heightMeters / 2,
  );
  return item;
}

let catalogPreviews: Record<string, string> | undefined;

// Offline export only (tools/robotics/export-field-catalog.mjs). The editor reads
// the generated atlas so a project never needs a second renderer for the palette.
export function renderCatalogPreviews(): Record<string, string> {
  if (catalogPreviews) return catalogPreviews;
  const images: Record<string, string> = {};
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  try {
    renderer.setSize(200, 140, false);
    renderer.setClearColor(0xffffff, 0);
    const stage = new THREE.Scene();
    const sun = new THREE.DirectionalLight(0xfffcf6, 2);
    sun.position.set(-1, -1, 2.3);
    stage.add(new THREE.HemisphereLight(0xffffff, 0xc1c8d2, 1.7), sun);
    const capture = (id: string, group: THREE.Group) => {
      stage.add(group);
      try {
        const bounds = new THREE.Box3().setFromObject(group);
        const center = bounds.getCenter(new THREE.Vector3());
        const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 10);
        camera.up.set(0, 0, 1);
        camera.position.copy(center).add(new THREE.Vector3(0.7, -1, 0.63));
        camera.lookAt(center);
        camera.updateMatrixWorld();
        const viewBounds = bounds.applyMatrix4(camera.matrixWorldInverse);
        const span = viewBounds.getSize(new THREE.Vector3());
        const halfHeight = Math.max(span.y, (span.x * 140) / 200) * 0.64;
        camera.top = halfHeight;
        camera.bottom = -halfHeight;
        camera.right = (halfHeight * 200) / 140;
        camera.left = -camera.right;
        camera.updateProjectionMatrix();
        renderer.render(stage, camera);
        images[id] = renderer.domElement.toDataURL();
      } finally {
        stage.remove(group);
        disposeSpatialResources(group);
      }
    };
    const origin = { xMeters: 0, yMeters: 0 };
    for (const item of FIELD_CATALOG) {
      if (item.kind === 'wall')
        capture(item.id, createWall(buildCatalogWall(item.id, origin, item)));
      else if (item.kind === 'ball')
        capture(item.id, createBall(buildCatalogBall(item.id, origin, item)));
      else capture(item.id, createBody(buildCatalogBody(item.kind, item.id, origin, item)));
    }
    const world = extendRoboticsWorld(createRoboticsWorldDocument());
    const size = world.field.tiles.sizeMeters;
    for (const stamp of [
      'straight',
      'turn',
      't-junction',
      'cross',
    ] as const satisfies readonly RoboticsTileStampKind[]) {
      const group = new THREE.Group();
      addMesh(
        group,
        new THREE.BoxGeometry(size, size, 0.006),
        metal(0xe4e4df, 0.9),
        size / 2,
        size / 2,
        -0.003,
      );
      for (const mark of createRoboticsTileStamp(stamp, world, origin).world.field.floorMarks) {
        if (mark.kind !== 'area')
          addMesh(group, strokeGeometry(mark), new THREE.MeshBasicMaterial({ color: mark.color }));
      }
      capture('stamp-' + stamp, group);
    }
    catalogPreviews = images;
    return images;
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

function placementGeometryKey(placement: SpatialPlacement): string {
  switch (placement.kind) {
    case 'wall':
      return [
        'wall',
        placement.object.appearance?.variantId,
        placement.object.widthMeters,
        placement.object.heightMeters,
        placement.object.verticalHeightMeters,
      ].join(':');
    case 'ball':
      return ['ball', placement.object.radiusMeters].join(':');
    case 'can':
      return [
        'can',
        placement.object.radiusMeters,
        placement.object.heightMeters,
        placement.object.massKg,
      ].join(':');
    case 'box':
      return [
        'box',
        placement.object.appearance?.variantId,
        placement.object.widthMeters,
        placement.object.depthMeters,
        placement.object.heightMeters,
      ].join(':');
  }
}

export interface FieldGuides {
  range: 'always' | 'off';
  lineSensors: boolean;
  zoneNumbers: boolean;
  finishEffects: boolean;
  trail: boolean;
  start: boolean;
  labels: boolean;
  zones: boolean;
}
export const defaultFieldGuides: FieldGuides = {
  range: 'off',
  lineSensors: false,
  zoneNumbers: true,
  finishEffects: true,
  trail: true,
  start: true,
  labels: true,
  zones: true,
};

export function createFieldSpatialScene(
  world: RoboticsFieldGeometry,
  invalidate: () => void,
  roundRobot = false,
  assembly?: StudioAssemblyDocument,
) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(assembly ? 0xedf0f5 : SPATIAL_FIELD_BACKGROUND);
  const field = world.field;
  const width = field.widthMeters;
  const height = field.heightMeters;
  const clippingPlanes = [
    new THREE.Plane(new THREE.Vector3(1, 0, 0), 0),
    new THREE.Plane(new THREE.Vector3(-1, 0, 0), width),
    new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
    new THREE.Plane(new THREE.Vector3(0, -1, 0), height),
  ];
  const objects = new Map<RoboticsObjectKey, THREE.Object3D>();
  const previewRoots = new Map<RoboticsObjectKey, Set<THREE.Object3D>>();
  const previewPositions = new Map<THREE.Object3D, THREE.Vector3>();
  const previewRotations = new Map<THREE.Object3D, THREE.Quaternion>();
  const objectKeys = new WeakMap<THREE.Object3D, RoboticsObjectKey>();
  function addPickable(key: RoboticsObjectKey, item: THREE.Object3D): void {
    item.name ||= key;
    objects.set(key, item);
    const roots = previewRoots.get(key) ?? new Set<THREE.Object3D>();
    roots.add(item);
    previewRoots.set(key, roots);
    objectKeys.set(item, key);
  }

  if (assembly) {
    // Studio uses Y up, with depth toward the viewer. Lab uses Z up and
    // distance from the near edge along +Y. Lighting does not affect sensors.
    const sun = new THREE.DirectionalLight(0xfffaf3, 2.7);
    sun.position.set(3, -3, 5);
    const fill = new THREE.DirectionalLight(0xd4e0f3, 0.75);
    fill.position.set(-3, 3, 2);
    const sky = new THREE.HemisphereLight(0xffffff, 0x8c98ad, 1.9);
    sky.position.copy(BODY_Z);
    scene.add(sky, sun, fill);
  } else {
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(width * 0.15, -height, Math.max(width, height) * 1.5);
    scene.add(new THREE.HemisphereLight(0xffffff, 0xb8bec5, 1.65), sun);
  }
  const surfaceColors = { smooth: 0xdbdde1, wood: 0xe1dfdb, carpet: 0xd4d8d8 };
  const floor = metal(field.floorColor ?? surfaceColors[field.surface ?? 'smooth'], 0.93);
  const roundTable = field.table === 'circle' && width === height;
  addMesh(
    scene,
    roundTable
      ? uprightCylinder(width / 2, 0.012, 96)
      : new THREE.BoxGeometry(width, height, 0.012),
    floor,
    width / 2,
    height / 2,
    -0.006,
  );
  // The visible rim sits outside the field. The simulation owns its contact planes.

  const rimWidth = assembly
    ? 0.035
    : Math.min(0.045, Math.max(0.018, Math.max(width, height) * 0.008));
  const rimHeight = assembly ? 0.0475 : rimWidth * 1.25;
  if (field.border !== false) {
    const rimMaterial = assembly ? metal(0x69727d, 0.7, 0.04) : metal(0x47505b, 0.78);
    if (roundTable) {
      const radius = width / 2;
      rimMaterial.side = THREE.DoubleSide;
      const wall = new THREE.CylinderGeometry(
        radius + 0.025,
        radius + 0.025,
        0.055,
        128,
        1,
        true,
      ).rotateX(Math.PI / 2);
      addMesh(scene, wall, rimMaterial, radius, radius, 0.0275);
      addMesh(
        scene,
        new THREE.RingGeometry(radius + 0.009, radius + 0.034, 128),
        metal(0x7b8da7, 0.65),
        radius,
        radius,
        0.055,
      );
    } else {
      for (const y of [-rimWidth / 2, height + rimWidth / 2])
        addMesh(
          scene,
          new THREE.BoxGeometry(width + rimWidth * 2, rimWidth, rimHeight),
          rimMaterial,
          width / 2,
          y,
          rimHeight / 2,
        );
      for (const x of [-rimWidth / 2, width + rimWidth / 2])
        addMesh(
          scene,
          new THREE.BoxGeometry(rimWidth, height, rimHeight),
          rimMaterial,
          x,
          height / 2,
          rimHeight / 2,
        );
    }
  } else {
    // Match the flat surrounding floor used by the unbounded simulation.
    addMesh(
      scene,
      new THREE.PlaneGeometry(Math.max(20, width + 4), Math.max(20, height + 4)),
      metal(0xe8ecf1, 0.98),
      width / 2,
      height / 2,
      -0.013,
    );
  }
  accentEdges(scene);
  const metricGrid = new THREE.Group();
  metricGrid.name = 'metric-grid';
  scene.add(metricGrid);
  addGroundLines(
    metricGrid,
    width,
    height,
    field.gridMeters,
    new THREE.LineBasicMaterial({
      color: 0x8d929b,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    }),
    GROUND / 4,
    roundTable,
  );
  if (field.tiles?.enabled) {
    addGroundLines(
      scene,
      width,
      height,
      field.tiles.sizeMeters,
      new THREE.LineBasicMaterial({
        color: 0x8b9098,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      }),
      GROUND / 3,
      roundTable,
    );
  }

  const startColor = 0x12798b;
  const startX = world.initialPose.xMeters;
  const startY = world.initialPose.yMeters;
  const start = new THREE.PlaneGeometry(START_SIZE, START_SIZE);
  const startFill = addMesh(
    scene,
    start,
    new THREE.MeshBasicMaterial({
      color: startColor,
      transparent: true,
      opacity: assembly ? 0.08 : 0.36,
      depthWrite: false,
    }),
    startX,
    startY,
    GROUND * 1.1,
  );
  startFill.renderOrder = START_ORDER;
  const startBorder = new THREE.LineSegments(
    new THREE.EdgesGeometry(start),
    new THREE.LineBasicMaterial({ color: startColor, transparent: true, depthWrite: false }),
  );
  startBorder.position.set(startX, startY, GROUND * 1.2);
  startBorder.renderOrder = START_ORDER + 1;
  scene.add(startBorder);
  const startText = addMesh(
    scene,
    new THREE.PlaneGeometry(0.16, 0.04),
    new THREE.MeshBasicMaterial({
      map: textTexture('СТАРТ', '#ebfdff'),
      transparent: true,
      depthWrite: false,
    }),
    startX,
    startY - 0.121,
    GROUND * 1.3,
  );
  startText.renderOrder = START_ORDER + 2;
  const startGuides = [startFill, startBorder, startText];
  // A centimetre-sized light patch, drawn through the sensor housing.
  // Never pickable and never added to the physical field.
  const spots: THREE.Mesh[] = [];
  function showProbes(
    pose: RoboticsWorldState['pose'],
    chassis: RoboticsWorldState['chassis'],
    enabled: boolean,
  ) {
    for (const spot of spots) if (spot) spot.visible = false;
    if (!assembly || !enabled) return;
    for (let i = 0; i < 3 + rear; i++) {
      const point = studioLineProbe(assembly, pose, field, i, chassis, rear);
      if (
        !point ||
        point.xMeters < 0 ||
        point.yMeters < 0 ||
        point.xMeters > width ||
        point.yMeters > height
      )
        continue;
      let spot = spots[i];
      if (!spot) {
        const ink = (color: number) =>
          new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: 0.93,
            depthTest: false,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
        spot = addMesh(scene, new THREE.CircleGeometry(0.007, 28), ink(0xfe4056));
        spot.name = 'line-sensor-spot-' + i;
        spot.renderOrder = 950;
        const ring = addMesh(spot, new THREE.RingGeometry(0.007, 0.009, 28), ink(0xffffff));
        ring.renderOrder = 951;
        spots[i] = spot;
      }
      spot.visible = true;
      spot.position.set(
        point.xMeters,
        point.yMeters,
        GROUND * 2 +
          ('zMeters' in point && typeof point.zMeters === 'number'
            ? point.zMeters
            : terrainHeight(field.obstacles, point.xMeters, point.yMeters)),
      );
    }
  }
  for (const guide of startGuides) guide.name = 'start-guide';

  const zones: THREE.Object3D[] = [];
  const courseSigns: {
    item: THREE.Object3D;
    id: string;
    ink: THREE.MeshBasicMaterial;
    color: THREE.Color;
    badge: THREE.Object3D;
    role: string;
  }[] = [];
  const markingObjects: THREE.Object3D[] = [];
  for (const { first: mark, index, tail } of strokeBatches(field.floorMarks)) {
    const material = new THREE.MeshBasicMaterial({
      color: mark.color,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      transparent: true,
      opacity: mark.kind === 'area' ? 0.65 : 1,
      depthWrite: false,
      clippingPlanes,
    });
    const item =
      mark.kind === 'area'
        ? addMesh(
            scene,
            mark.zone?.role === 'checkpoint'
              ? new THREE.CircleGeometry(0.5, 64).scale(mark.widthMeters, mark.heightMeters, 1)
              : new THREE.PlaneGeometry(mark.widthMeters, mark.heightMeters),
            material,
            mark.xMeters + mark.widthMeters / 2,
            mark.yMeters + mark.heightMeters / 2,
            GROUND,
          )
        : addMesh(scene, strokeGeometry(mark, field.obstacles, tail), material);
    if (mark.kind === 'area') {
      zones.push(item);
      if (mark.zone) {
        const zone = mark.zone;
        const circle = zone.role === 'checkpoint';
        item.rotation.z = zone.headingRadians ?? 0;
        item.position.z += zone.level + 0.0006;
        material.opacity = zone.ink ? 1 : 0.3;
        const ring = new THREE.MeshBasicMaterial({
          color: mark.color,
          transparent: true,
          opacity: 0.97,
          depthWrite: false,
        });
        const rim = addMesh(
          item,
          circle
            ? new THREE.RingGeometry(0.455, 0.5, 64).scale(mark.widthMeters, mark.heightMeters, 1)
            : new THREE.RingGeometry(0.65, Math.SQRT1_2, 4, 1, Math.PI / 4).scale(
                mark.widthMeters,
                mark.heightMeters,
                1,
              ),
          ring,
          0,
          0,
          0.0004,
        );
        const name = circle ? String(zone.sequence) : zone.role === 'start' ? 'СТАРТ' : 'ФИНИШ';
        const w = Math.min(mark.widthMeters, mark.heightMeters);
        const badge = addMesh(
          item,
          new THREE.PlaneGeometry(w * (circle ? 1.32 : 0.93), w * (circle ? 0.33 : 0.235)),
          new THREE.MeshBasicMaterial({
            map: textTexture(name, '#142137'),
            transparent: true,
            depthWrite: false,
          }),
          0,
          0,
          0.0009,
        );
        badge.name = 'course-label';
        badge.renderOrder = rim.renderOrder = markOrder(field.floorMarks.length + 2);
        if (zone.direction !== undefined) {
          const arrow = addMesh(
            item,
            new THREE.CircleGeometry(w * 0.085, 3),
            new THREE.MeshBasicMaterial({ color: 0x12264a, transparent: true, depthWrite: false }),
            0,
            0,
            0.001,
          );
          arrow.rotation.z = (zone.direction * Math.PI) / 180 - item.rotation.z;
          arrow.position.x = w * 0.34 * Math.cos(arrow.rotation.z);
          arrow.position.y = w * 0.34 * Math.sin(arrow.rotation.z);
          arrow.renderOrder = rim.renderOrder;
        }
        courseSigns.push({
          item,
          id: mark.id,
          ink: material,
          color: material.color.clone(),
          badge,
          role: zone.role,
        });
      }
    }
    item.renderOrder = markOrder(index);
    // A stamp can consist of several marks. All select its same authored group.
    const key: RoboticsObjectKey = mark.groupId ? `mark-group:${mark.groupId}` : `mark:${mark.id}`;
    if (mark.backingMeters && mark.groupPivot) {
      const backing = addMesh(
        scene,
        new THREE.PlaneGeometry(
          mark.tileWidthMeters ?? mark.backingMeters,
          mark.tileDepthMeters ?? mark.backingMeters,
        ),
        new THREE.MeshBasicMaterial({
          color: 0x27323d,
          transparent: true,
          depthWrite: false,
          clippingPlanes,
        }),
        mark.groupPivot.xMeters,
        mark.groupPivot.yMeters,
        GROUND / 2,
      );
      backing.rotation.z = mark.tileHeadingRadians ?? 0;
      backing.renderOrder = markOrder(index - 0.5);
      addPickable(key, backing);
      markingObjects.push(backing);
    }
    addPickable(key, item);
    markingObjects.push(item);
  }

  const decorations = new THREE.Group();
  scene.add(decorations);
  const disposeDecorations = createDecorations(
    decorations,
    field.visuals ?? [],
    addPickable,
    invalidate,
    clippingPlanes,
  );

  const labels = (field.visuals ?? [])
    .filter((v) => v.kind === 'text')
    .map((v) => objects.get(('decoration:' + v.id) as RoboticsObjectKey));
  // A cheap visual contact shadow anchors small field objects at all zoom levels.
  // It does not depend on simulated forces or modify any world geometry.
  const shadowGeometry = new THREE.PlaneGeometry(2, 2);
  const shadowMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        float radius = length((vUv - 0.5) * 2.0);
        float alpha = 0.34 * (1.0 - smoothstep(0.3, 1.0, radius));
        gl_FragColor = vec4(0.08, 0.14, 0.19, alpha);
      }`,
  });
  const contactShadows = new Map<THREE.Object3D, THREE.Object3D>();
  function addShadow(parent: THREE.Group, halfWidth: number, halfDepth: number): void {
    const shadow = addMesh(parent, shadowGeometry, shadowMaterial, 0, 0, GROUND * 1.6);
    contactShadows.set(parent, shadow);
    shadow.scale.set(halfWidth * 1.65, halfDepth * 1.65, 1);
    shadow.renderOrder = START_ORDER + 3;
  }

  // Templates and walls can share materials with another object or even the
  // robot preview. Tint only the selected instance, once per selection.
  const selectedColor = new THREE.Color(0xb5c7ff);
  let highlighted: THREE.Object3D | undefined;
  let highlightedChildren = 0;
  const originals = new Map<THREE.Mesh | THREE.LineSegments, THREE.Material | THREE.Material[]>();
  const colors = new Map<THREE.Material, THREE.Material>();
  function highlight(root?: THREE.Object3D) {
    if (root === highlighted && (!root || root.children.length === highlightedChildren)) return;
    for (const [mesh, source] of originals) mesh.material = source;
    for (const material of colors.values()) material.dispose();
    colors.clear();
    originals.clear();
    highlighted = root;
    if (!root) return;
    highlightedChildren = root.children.length;
    function selectedMaterial(base: THREE.Material) {
      if (!(
        base instanceof THREE.MeshStandardMaterial ||
        base instanceof THREE.MeshBasicMaterial ||
        base instanceof THREE.LineBasicMaterial
      ))
        return base;
      const reused = colors.get(base);
      if (reused) return reused;
      const tinted = base.clone();
      if (tinted instanceof THREE.LineBasicMaterial) {
        tinted.color.setHex(0x3f5ed1);
        tinted.opacity = 0.9;
      } else tinted.color.lerp(selectedColor, 0.14);
      colors.set(base, tinted);
      return tinted;
    }
    root.traverse((node) => {
      if (
        !(
          node instanceof THREE.Mesh ||
          (node instanceof THREE.LineSegments &&
            (node.name === 'studio-field-edges' || node.name === 'studio-cad-edges'))
        ) ||
        node.material === shadowMaterial
      )
        return;
      originals.set(node, node.material);
      node.material = Array.isArray(node.material)
        ? node.material.map(selectedMaterial)
        : selectedMaterial(node.material);
    });
  }

  const wallMaterial = metal(0xad7749, 0.67);
  const wallCap = metal(0xc79664, 0.52);
  for (const wall of field.obstacles) {
    const group = wall.appearance ? createWall(wall) : createWall(wall, wallMaterial, wallCap);
    accentEdges(group);
    placeWall(group, wall);
    scene.add(group);
    addPickable(`wall:${wall.id}`, group);
  }

  const ballMeshes = new Map<string, THREE.Group>();
  for (const ball of field.balls) {
    const item = fieldBall(ball);
    addShadow(item, ball.radiusMeters, ball.radiusMeters);
    scene.add(item);
    addPickable(`ball:${ball.id}`, item);
    ballMeshes.set(ball.id, item);
  }

  const bodyMeshes = new Map<string, THREE.Group>();
  for (const body of field.bodies ?? []) {
    const item = createBody(body);
    accentEdges(item);
    if (body.kind === 'box') addShadow(item, body.widthMeters / 2, body.depthMeters / 2);
    else addShadow(item, body.radiusMeters, body.radiusMeters);
    scene.add(item);
    addPickable(`body:${body.id}`, item);
    bodyMeshes.set(body.id, item);
  }

  const robot = createRobotVisual(
    world.robot,
    () => {
      if (highlighted === robot) highlight(robot);
      invalidate();
    },
    roundRobot,
    assembly,
  );
  const mounts = rangeSockets(world, assembly);
  const rear = rearLineCount(world, assembly);
  if (mounts.length || rear) robot.add(rangeHardware(mounts, rear, assembly?.selected === 'round'));
  addShadow(
    robot,
    world.robot.bodyLengthMeters / 2,
    (world.robot.wheelTrackMeters + world.robot.wheelWidthMeters) / 2,
  );
  scene.add(robot);
  addPickable('robot', robot);

  const pathPositions = new THREE.BufferAttribute(new Float32Array(TRAIL_CAPACITY * 3), 3);
  pathPositions.setUsage(THREE.DynamicDrawUsage);
  const pathGeometry = new THREE.BufferGeometry().setAttribute('position', pathPositions);
  pathGeometry.setDrawRange(0, 0);
  const pathEdges = new THREE.BufferAttribute(new Uint16Array(TRAIL_CAPACITY * 2), 1);
  pathGeometry.setIndex(pathEdges);
  const path = new THREE.LineSegments(
    pathGeometry,
    new THREE.LineBasicMaterial({ color: 0xb15416 }),
  );
  path.name = 'robot-trail';
  path.frustumCulled = false;
  scene.add(path);

  const rangePositions = new THREE.BufferAttribute(new Float32Array(6), 3);
  rangePositions.setUsage(THREE.DynamicDrawUsage);
  const rangeGeometry = new THREE.BufferGeometry().setAttribute('position', rangePositions);
  const range = new THREE.Line(rangeGeometry, new THREE.LineBasicMaterial({ color: 0x006d83 }));
  range.name = 'distance-guide';
  range.frustumCulled = false;
  scene.add(range);
  const guideTips = new THREE.Group();
  guideTips.name = 'distance-endpoints';
  const bead = new THREE.SphereGeometry(0.008, 12, 8);
  const emitter = addMesh(guideTips, bead, new THREE.MeshBasicMaterial({ color: 0x008ba6 }));
  const target = addMesh(guideTips, bead, new THREE.MeshBasicMaterial({ color: 0xeb672f }));
  scene.add(guideTips);

  // This is a visual guide to the measured ray. Neither the guide nor
  // its end rings contribute collision shapes or simulated sensor hits.
  const beam = new THREE.Group();
  beam.name = 'distance-beam';
  const envelope = new THREE.Mesh(
    new THREE.ConeGeometry(1, 1, 40, 1, true).translate(0, -0.5, 0).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0x199dbc,
      transparent: true,
      opacity: 0.09,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  const section = new THREE.Mesh(
    new THREE.RingGeometry(0.967, 1, 48),
    new THREE.MeshBasicMaterial({
      color: 0x147895,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  section.position.z = 0.999;
  beam.add(envelope, section);
  beam.traverse((node) => {
    node.raycast = () => {};
  });
  scene.add(beam);
  const extraBeams = mounts.map((m) => {
    const volume = beam.clone();
    volume.name = 'distance-beam-' + m.port;
    volume.traverse((node) => {
      node.raycast = () => {};
    });
    scene.add(volume);
    return { volume, m };
  });
  const axis = new THREE.Vector3(0, 0, 1);
  const delta = new THREE.Vector3();
  // Only legacy fields use the wireframe. Studio highlights follow the
  // authored shape, including rotated images and each segment of a tile.
  const strokes = new THREE.Group();
  scene.add(strokes);
  const strokeInk = new THREE.MeshBasicMaterial({
    color: 0x355cff,
    transparent: true,
    opacity: 0.45,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  let strokeKey: RoboticsObjectKey | null = null;
  function highlightStroke(key: RoboticsObjectKey | null) {
    if (key !== strokeKey) {
      strokes.clear();
      strokeKey = key;
      if (key)
        for (const root of previewRoots.get(key) ?? []) {
          if (!(root instanceof THREE.Mesh)) continue;
          // Reuse the precise stroke mesh including any terrain projection.
          const selection = addMesh(strokes, root.geometry, strokeInk);
          selection.renderOrder = 400;
          selection.raycast = () => {};
          selection.name = 'selected-stroke';
        }
    }
    if (!key) return;
    let index = 0;
    for (const root of previewRoots.get(key) ?? []) {
      if (!(root instanceof THREE.Mesh)) continue;
      const selection = strokes.children[index++]!;
      selection.position.copy(root.position);
      selection.quaternion.copy(root.quaternion);
      selection.visible = root.visible;
    }
  }
  const outline = new THREE.Box3Helper(new THREE.Box3(), assembly ? 0x4863ff : 0x00697e);
  outline.visible = false;
  const selectionFrame = new THREE.Group();
  selectionFrame.add(outline);
  scene.add(selectionFrame);
  outline.renderOrder = 10;
  (outline.material as THREE.LineBasicMaterial).depthTest = false;
  (outline.material as THREE.LineBasicMaterial).transparent = true;
  const footprint = new THREE.Group();
  footprint.name = 'selection-footprint';
  // Studio v29 uses a thin contour at the actual contact boundary. Explicitly
  // repeat the first point so the software renderer closes the same loop.
  const border = new THREE.LineBasicMaterial({
    color: 0x4f68df,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    toneMapped: false,
  });
  const disk = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(
      Array.from(
        { length: 65 },
        (_, i) => new THREE.Vector3(Math.cos((i * Math.PI) / 32), Math.sin((i * Math.PI) / 32), 0),
      ),
    ),
    border,
  );
  const square = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
        [-1, -1],
      ].map(([x, y]) => new THREE.Vector3(x, y, 0)),
    ),
    border,
  );
  // A tilted box projects to a hexagon in general. A tipped cylinder is
  // bounded by the two projected end caps. Keep one extra closing vertex.
  const vertices = new THREE.BufferAttribute(new Float32Array((2 * 32 + 1) * 3), 3);
  const perimeter = new THREE.BufferGeometry().setAttribute('position', vertices);
  const projected = new THREE.Line(perimeter, border);
  projected.name = 'tilted-contact';
  projected.frustumCulled = false;
  for (const shape of [disk, square, projected]) {
    shape.renderOrder = 20;
    shape.raycast = () => {};
    footprint.add(shape);
  }
  function slopedProfile(
    q: THREE.Quaternion,
    sx: number,
    sy: number,
    h: number,
    cylinder: boolean,
    wall?: RoboticsRectObstacle,
  ) {
    const points: THREE.Vector2[] = [];
    let minZ = Infinity;
    if (wall) {
      const origin = terrainFrame(wall);
      for (const v of terrainHull(wall)) {
        minZ = Math.min(minZ, v.z - origin.z);
        points.push(new THREE.Vector2(v.x - origin.x, v.y - origin.y));
      }
    } else {
      const p = new THREE.Vector3();
      const count = cylinder ? 32 : 4;
      for (const z of [0, h])
        for (let i = 0; i < count; i++) {
          if (count === 4) p.set(i & 1 ? sx : -sx, i & 2 ? sy : -sy, z);
          else
            p.set(
              sx * Math.cos((2 * Math.PI * i) / count),
              sy * Math.sin((2 * Math.PI * i) / count),
              z,
            );
          p.applyQuaternion(q);
          minZ = Math.min(minZ, p.z);
          points.push(new THREE.Vector2(p.x, p.y));
        }
    }
    return { outline: projectedHull(points), minZ };
  }
  let profile = '';
  let bottom = 0;
  function contact(
    root: THREE.Object3D,
    body: Pick<RoboticsBody, 'kind' | 'heightMeters'> | undefined,
    sx: number,
    sy: number,
    round: boolean,
    wall?: RoboticsRectObstacle,
    ballRadius = 0,
  ) {
    const q = root.quaternion;
    const sloped = !!(body || wall) && Math.abs(q.x) + Math.abs(q.y) > 1e-5;
    projected.visible = sloped;
    disk.visible = !sloped && round;
    square.visible = !sloped && !round;
    if (!sloped) {
      footprint.position.copy(root.position);
      footprint.position.z = Math.max(0, root.position.z - ballRadius) + GROUND * 1.75;
      footprint.rotation.z = ballRadius ? 0 : root.rotation.z;
      footprint.scale.set(sx, sy, 1);
      return;
    }
    const h = body?.heightMeters ?? wall?.verticalHeightMeters ?? 0.1;
    const key = [body?.kind ?? wall?.appearance?.variantId, sx, sy, h, q.x, q.y, q.z, q.w].join(
      ':',
    );
    if (profile !== key) {
      profile = key;
      const { outline, minZ } = slopedProfile(q, sx, sy, h, body?.kind === 'can', wall);
      bottom = minZ;
      outline.forEach((v, i) => vertices.setXYZ(i, v.x, v.y, 0));
      vertices.copyAt(outline.length, vertices, 0);
      vertices.needsUpdate = true;
      perimeter.setDrawRange(0, outline.length + 1);
    }
    footprint.position.copy(root.position);
    footprint.position.z = Math.max(0, root.position.z + bottom) + GROUND * 1.75;
    footprint.rotation.z = 0;
    footprint.scale.setScalar(1);
  }
  // One reversible draft per viewport. Only the chosen mesh and its contact
  // silhouette are transformed while dragging. Geometries stay shared.
  let restoreSize: ((restoreContact: boolean) => void) | undefined;
  function previewResize(value: FieldResize | null) {
    restoreSize?.(value === null);
    restoreSize = undefined;
    if (!value) return;
    const root = objects.get(value.key);
    if (!root) return;
    const position = root.position.clone(),
      scale = root.scale.clone();
    const rotation = root.quaternion.clone();
    const shadow = contactShadows.get(root);
    const shadowVisible = shadow?.visible;
    const planar = value.key.startsWith('decoration:');
    const original = field.bodies?.find((b) => value.key === 'body:' + b.id);
    const originalWall = field.obstacles.find((w) => value.key === 'wall:' + w.id);
    restoreSize = (restoreContact) => {
      root.position.copy(position);
      root.scale.copy(scale);
      root.quaternion.copy(rotation);
      if (shadow && shadowVisible !== undefined) shadow.visible = shadowVisible;
      if (restoreContact)
        contact(
          root,
          original,
          value.size[0] / value.scale.x / 2,
          value.size[1] / value.scale.y / 2,
          planar &&
            field.visuals?.find((v) => value.key === 'decoration:' + v.id)?.kind === 'circle',
          originalWall,
        );
    };
    root.scale.multiply(value.scale);
    if (planar) root.position.add(value.shift);
    const body = value.world.field.bodies?.find((b) => value.key === 'body:' + b.id);
    const wall = value.world.field.obstacles.find((w) => value.key === 'wall:' + w.id);
    if (wall) placeWall(root, wall);
    if (body) placePart(root, body);
    contact(
      root,
      body,
      value.size[0] / 2,
      value.size[1] / 2,
      planar && field.visuals?.find((v) => value.key === 'decoration:' + v.id)?.kind === 'circle',
      wall,
    );
  }
  footprint.visible = false;
  scene.add(footprint);
  const poseBounds = new THREE.Box3();
  function placeWall(root: THREE.Object3D, wall: RoboticsRectObstacle) {
    const frame = terrainFrame(wall);
    root.position.set(frame.x, frame.y, frame.z);
    root.quaternion.set(...frame.rotation);
  }
  function placePart(
    root: THREE.Object3D,
    source: NonNullable<typeof field.bodies>[number] | (typeof field.balls)[number],
    elevation?: number,
  ) {
    const base = elevation ?? source.baseHeightMeters ?? terrainBottom(field.obstacles, source);
    if ('kind' in source) {
      pose3d(
        root,
        bodyTransform(source, base),
        source.xMeters,
        source.yMeters,
        source.heightMeters / 2,
      );
    } else {
      pose3d(
        root,
        { rotation: bodyRotation(source), centerZMeters: base + source.radiusMeters },
        source.xMeters,
        source.yMeters,
        0,
        source.radiusMeters,
      );
    }
  }
  function pose3d(
    item: THREE.Object3D,
    frame: Pick<NonNullable<RoboticsWorldState['chassis']>, 'rotation' | 'centerZMeters'>,
    x: number,
    y: number,
    halfHeight: number,
    ballRadius = 0,
  ) {
    item.quaternion.set(...frame.rotation);
    item.position.set(x, y, frame.centerZMeters);
    item.translateZ(-halfHeight);
    const shadow = contactShadows.get(item);
    if (shadow && ballRadius) {
      shadow.visible = Math.abs(frame.centerZMeters - ballRadius) < 0.002;
      shadow.quaternion.copy(item.quaternion).invert();
      shadow.position.set(0, 0, GROUND * 1.6 - ballRadius).applyQuaternion(shadow.quaternion);
    } else if (shadow)
      shadow.visible =
        Math.abs(item.position.z) < 0.002 &&
        Math.abs(item.quaternion.x) + Math.abs(item.quaternion.y) < 0.03;
  }
  function applySnapshot(
    state: RoboticsWorldState | undefined,
    distance: RoboticsDistanceMeasurement | undefined,
    grid: boolean,
    selection: RoboticsObjectKey | null,
    preview?: import('./RobotFieldSpatialView').SpatialObjectPreview | null,
    guides: FieldGuides = defaultFieldGuides,
  ): void {
    previewResize(null);
    // Restore exact base transforms: drafts never accumulate deltas or rebuild resources.
    for (const [item, position] of previewPositions) item.position.copy(position);
    previewPositions.clear();
    for (const [item, rotation] of previewRotations) item.quaternion.copy(rotation);
    previewRotations.clear();
    updateStudioRobotWheels(robot, state);
    const balls = new Map(state?.balls.map((ball) => [ball.id, ball]));
    const bodies = new Map(state?.bodies?.map((body) => [body.id, body]));
    const edit =
      preview && [preview.dxMeters, preview.dyMeters].every(Number.isFinite) ? preview : undefined;
    function draft<T extends RoboticsPoint & { headingRadians?: number }>(
      source: T,
      change: NonNullable<typeof edit>,
    ) {
      return {
        ...source,
        xMeters: source.xMeters + change.dxMeters,
        yMeters: source.yMeters + change.dyMeters,
        headingRadians: (source.headingRadians ?? 0) + (change.yaw ?? 0),
        ...change.angles,
      };
    }
    const pose = state?.pose ?? world.initialPose;
    const movingStart = edit?.key === 'robot';
    const shown = movingStart ? draft(pose, edit) : pose;
    const halfZ = Math.max(0.026, world.robot.wheelRadiusMeters * 1.25);
    const shownChassis =
      !movingStart && state?.chassis
        ? state.chassis
        : {
            ...roadFrame(field.obstacles, shown, halfZ),
            velocityZMetersPerSecond: 0,
            spin: [0, 0, 0] as const,
          };
    pose3d(robot, shownChassis, shown.xMeters, shown.yMeters, halfZ);
    for (const [index, source] of field.balls.entries()) {
      const current = balls.get(source.id) ?? source;
      const item = ballMeshes.get(source.id)!;
      const frame = balls.get(source.id)?.spatial;
      const pushed = edit?.pushed?.balls[index];
      if (pushed && pushed !== source && pushed.id === source.id) placePart(item, pushed);
      else if (edit?.key === 'ball:' + source.id) placePart(item, draft(source, edit));
      else if (frame) pose3d(item, frame, current.xMeters, current.yMeters, 0, source.radiusMeters);
      else
        placePart(
          item,
          current === source
            ? source
            : {
                ...source,
                xMeters: current.xMeters,
                yMeters: current.yMeters,
                headingRadians: current.headingRadians ?? source.headingRadians ?? 0,
              },
        );
    }
    for (const [index, source] of (field.bodies ?? []).entries()) {
      const current = bodies.get(source.id) ?? source;
      const item = bodyMeshes.get(source.id)!;
      const frame = bodies.get(source.id)?.spatial;
      const pushed = edit?.pushed?.bodies?.[index];
      if (pushed && pushed !== source && pushed.id === source.id) placePart(item, pushed);
      else if (edit?.key === 'body:' + source.id) placePart(item, draft(source, edit));
      else if (frame)
        pose3d(item, frame, current.xMeters, current.yMeters, source.heightMeters / 2);
      else
        placePart(
          item,
          current === source ? source : { ...source, ...current },
          bodies.get(source.id)?.elevationMeters,
        );
    }
    showProbes(shown, shownChassis, guides.lineSensors);
    path.visible = guides.trail;
    for (const zone of zones) zone.visible = guides.zones;
    for (const mark of courseSigns) {
      const visited =
        mark.role === 'finish'
          ? state?.course?.finishedAt != null
          : mark.role === 'start'
            ? state?.course?.startedAt != null
            : state?.course?.passed.includes(mark.id);
      mark.badge.visible = guides.zoneNumbers;
      if (visited) mark.ink.color.setHex(0x25c285);
      else mark.ink.color.copy(mark.color);
    }
    for (const label of labels) if (label) label.visible = guides.labels;
    const trail = guides.trail ? (state?.trail ?? []) : [];
    const offset = Math.max(0, trail.length - TRAIL_CAPACITY);
    let edges = 0;
    for (let index = offset; index < trail.length; index++) {
      if (index > offset && !trail[index]!.penStart) {
        pathEdges.setX(edges++, index - offset - 1);
        pathEdges.setX(edges++, index - offset);
      }
      const point = trail[index]!;
      pathPositions.setXYZ(index - offset, point.xMeters, point.yMeters, GROUND * 2);
    }
    pathPositions.needsUpdate = true;
    pathEdges.needsUpdate = true;
    pathGeometry.setDrawRange(0, edges);
    const selectedModel = assembly?.selected;
    const supportsRange =
      !selectedModel ||
      selectedModel === 'ev3' ||
      ((selectedModel === 'user' || selectedModel === 'round') &&
        assembly?.rovers?.[selectedModel]?.parts?.['sensor'] !== null);
    // The start pose may be useful during a run. Sensor overlays are opt-in
    // and never determine whether a program gets a measurement.
    const showGuides =
      !assembly ||
      selection === 'robot' ||
      preview?.key === 'robot' ||
      (state?.atMicroseconds ?? 0) > 0;
    for (const guide of startGuides) guide.visible = guides.start && showGuides;
    range.visible =
      guides.range === 'always' &&
      supportsRange &&
      Boolean(distance?.origin && distance.hit && distance.status === 'ok');
    guideTips.visible = range.visible;
    beam.visible = false;
    if (range.visible && distance?.origin && distance.hit) {
      const height =
        selectedModel === 'ev3'
          ? 0.029749
          : selectedModel === 'round'
            ? 0.0652
            : selectedModel === 'user'
              ? 0.081
              : world.robot.wheelRadiusMeters * 1.55 + 0.012;
      rangePositions.setXYZ(
        0,
        distance.origin.xMeters,
        distance.origin.yMeters,
        distance.origin.zMeters ?? height,
      );
      rangePositions.setXYZ(
        1,
        distance.hit.xMeters,
        distance.hit.yMeters,
        distance.hit.zMeters ?? height,
      );
      emitter.position.fromBufferAttribute(rangePositions, 0);
      target.position.fromBufferAttribute(rangePositions, 1);
      rangePositions.needsUpdate = true;
      delta.subVectors(target.position, emitter.position);
      const length = delta.length();
      if (assembly && length > 0.001) {
        // The return marker follows the actual hit. Keep the transducer
        // axis fixed when an object enters from the edge of the aperture.
        if (distance.status === 'ok' && distance.axis) delta.set(...distance.axis);
        const radius = length * Math.tan(THREE.MathUtils.degToRad(7.5));
        beam.visible = true;
        beam.position.copy(emitter.position);
        beam.quaternion.setFromUnitVectors(axis, delta.normalize());
        beam.scale.set(radius, radius, length);
      }
    }
    for (const { volume, m } of extraBeams) {
      volume.visible = false;
      if (!m.enabled || !world.physicsProfile || guides.range === 'off') continue;
      // Public previews omit physicsProfile. Editable scenes supply an actual
      // document so rays also see rotated bodies and suspended obstacles.
      const reading = socketReading(world as RoboticsWorldDocument, m, state);
      if (reading.status !== 'ok') continue;
      const { origin, hit, distanceMeters } = reading;
      volume.position.set(origin.xMeters, origin.yMeters, origin.zMeters ?? m.height);
      delta.set(hit.xMeters, hit.yMeters, hit.zMeters ?? m.height).sub(volume.position);
      if (reading.axis) delta.set(...reading.axis);
      const radius = distanceMeters * Math.tan(THREE.MathUtils.degToRad(7.5));
      volume.scale.set(radius, radius, distanceMeters);
      volume.quaternion.setFromUnitVectors(axis, delta.normalize());
      volume.visible = true;
    }
    metricGrid.visible = grid;

    let wallDraft: RoboticsRectObstacle | undefined;
    if (preview && edit && !preview.key.startsWith('ball:') && !preview.key.startsWith('body:')) {
      const roots = new Set(previewRoots.get(preview.key));
      if (preview.key === 'robot') for (const guide of startGuides) roots.add(guide);
      const wall =
        preview.key.startsWith('wall:') &&
        field.obstacles.find((w) => preview.key === 'wall:' + w.id);
      if (wall) wallDraft = draft(wall, edit);
      for (const item of roots) {
        if (item === robot) continue;
        previewPositions.set(item, item.position.clone());
        if (wallDraft) {
          previewRotations.set(item, item.quaternion.clone());
          placeWall(item, wallDraft);
          continue;
        }
        item.position.x += preview.dxMeters;
        item.position.y += preview.dyMeters;
        if (preview.yaw && preview.pivot) {
          previewRotations.set(item, item.quaternion.clone());
          const pivot = new THREE.Vector3(preview.pivot.xMeters, preview.pivot.yMeters, 0);
          item.position.sub(pivot).applyAxisAngle(BODY_Z, preview.yaw).add(pivot);
          item.rotateOnWorldAxis(BODY_Z, preview.yaw);
        }
      }
    }
    const selected = selection ? objects.get(selection) : null;
    highlight(
      assembly && selected && selection && /^(?:robot$|body:|wall:|ball:)/.test(selection)
        ? selected
        : undefined,
    );
    outline.visible = !!selected && !assembly;
    footprint.visible = false;
    const planar = assembly && selection && selected?.visible;
    const visual =
      planar && selection.startsWith('decoration:')
        ? field.visuals?.find((v) => selection === 'decoration:' + v.id)
        : undefined;
    const area =
      planar && selection.startsWith('mark:')
        ? field.floorMarks.find((m) => selection === 'mark:' + m.id)
        : undefined;
    highlightStroke(
      planar && selection.startsWith('mark') && area?.kind !== 'area' ? selection : null,
    );
    if (selected) {
      if (visual || area?.kind === 'area') {
        const shape = visual ?? (area?.kind === 'area' ? area : undefined);
        if (shape) {
          footprint.visible = true;
          contact(
            selected,
            undefined,
            shape.widthMeters / 2,
            shape.heightMeters / 2,
            shape.kind === 'circle' || (shape.kind === 'area' && shape.zone?.role === 'checkpoint'),
          );
        }
      }
      const body = selection?.startsWith('body:')
        ? field.bodies?.find((item) => selection === 'body:' + item.id)
        : undefined;
      if (outline.visible) {
        if (body) {
          const x = body.kind === 'can' ? body.radiusMeters : body.widthMeters / 2;
          const y = body.kind === 'can' ? body.radiusMeters : body.depthMeters / 2;
          selectionFrame.position.copy(selected.position);
          selectionFrame.quaternion.copy(selected.quaternion);
          outline.box.min.set(-x, -y, 0);
          outline.box.max.set(x, y, body.heightMeters);
        } else {
          selectionFrame.position.set(0, 0, 0);
          selectionFrame.quaternion.identity();
          outline.box.setFromObject(selected);
        }
        if (selection?.startsWith('mark-group:')) {
          for (const part of markingObjects) {
            if (objectKeys.get(part) === selection)
              outline.box.union(poseBounds.setFromObject(part));
          }
        }
        outline.box.expandByScalar(0.008);
      }
      const ball = selection?.startsWith('ball:')
        ? field.balls.find((entry) => selection === 'ball:' + entry.id)
        : undefined;
      const wall = selection?.startsWith('wall:')
        ? wallDraft && 'wall:' + wallDraft.id === selection
          ? wallDraft
          : field.obstacles.find((entry) => selection === 'wall:' + entry.id)
        : undefined;
      const round = ball ?? (body?.kind === 'can' ? body : undefined);
      const box = body?.kind === 'box' ? body : undefined;
      const chassis = selection === 'robot' && assembly;
      if (round || box || wall || chassis) {
        footprint.visible = true;
        const sx = chassis
          ? world.robot.bodyLengthMeters / 2
          : (round?.radiusMeters ?? (box?.widthMeters ?? wall?.widthMeters ?? 0) / 2);
        const sy = chassis
          ? (world.robot.wheelTrackMeters + world.robot.wheelWidthMeters) / 2
          : (round?.radiusMeters ?? (box?.depthMeters ?? wall?.heightMeters ?? 0) / 2);
        contact(selected, body, sx, sy, !!(round || chassis), wall, ball?.radiusMeters);
      }
    }
  }

  const indices: number[] = [];
  for (let i = 1; i < 63; i++) indices.push(0, i, i + 1);
  let placementShape: {
    identity: string;
    root: THREE.Group;
    outline: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
    meshCount: number;
  } | null = null;
  let placementPreview: {
    kind: SpatialPlacement['kind'];
    key: RoboticsObjectKey;
    xMeters: number;
    yMeters: number;
    valid: boolean;
    meshCount: number;
  } | null = null;

  function clearPlacementPreview(): void {
    if (!placementShape) return;
    scene.remove(placementShape.root, placementShape.outline);
    disposeSpatialResources(placementShape.root);
    disposeSpatialResources(placementShape.outline);
    placementShape = null;
    placementPreview = null;
  }

  // The pending path belongs to the viewport. It must not move objects, be picked
  // as a saved mark, or affect line sensors before the drawing is committed.
  const pen = new THREE.Group();
  pen.name = 'field-stroke-preview';
  scene.add(pen);
  let currentStroke: FieldStroke | null = null;
  function setStroke(stroke: FieldStroke | null) {
    if (currentStroke === stroke) return;
    currentStroke = stroke;
    disposeSpatialResources(pen);
    if (!stroke) return;
    const points = stroke.points.map((p) => new THREE.Vector2(p.xMeters, p.yMeters));
    const first = points[0];
    if (!first) return;
    const path =
      stroke.curve && points[1] && points[2]
        ? new THREE.QuadraticBezierCurve(first, points[1], points[2]).getPoints(32)
        : points;
    const material = new THREE.MeshBasicMaterial({
      color: stroke.color,
      transparent: true,
      opacity: stroke.freehand ? 1 : 0.86,
      depthWrite: false,
      depthTest: false,
      clippingPlanes,
      side: THREE.DoubleSide,
    });
    const roads = field.obstacles;
    for (const run of inkRuns(
      roads,
      path.map((p) => ({ xMeters: p.x, yMeters: p.y })),
    )) {
      const segment = addMesh(
        pen,
        fieldInkGeometry(
          run.points.map((p) => new THREE.Vector2(p.xMeters, p.yMeters)),
          stroke.width,
          GROUND,
          markObstacles(roads, run),
          { clipToSurface: !!run.surfaceId },
        ),
        material,
      );
      segment.renderOrder = DECORATION_ORDER + 500;
    }
    if (stroke.freehand && points.length > 1) return;
    const node = new THREE.CircleGeometry(Math.max(0.008, stroke.width / 2), 16);
    for (const pt of points) {
      const dot = addMesh(
        pen,
        node,
        material,
        pt.x,
        pt.y,
        GROUND * 2 + terrainHeight(roads, pt.x, pt.y, Infinity),
      );
      dot.renderOrder = DECORATION_ORDER + 501;
    }
  }

  function setPlacementPreview(placement: SpatialPlacement | null): void {
    if (!placement) {
      clearPlacementPreview();
      return;
    }
    const identity = [
      placementGeometryKey(placement),
      placement.object.appearance?.variantId,
      placement.object.appearance?.color,
    ].join(':');
    if (placementShape?.identity !== identity) {
      clearPlacementPreview();
      const root =
        placement.kind === 'wall'
          ? createWall(placement.object)
          : placement.kind === 'ball'
            ? fieldBall(placement.object)
            : createBody(placement.object);
      root.name = 'field-placement-preview';
      let meshCount = 0;
      root.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        meshCount++;
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
          material.transparent = true;
          material.opacity = 0.55;
          material.depthWrite = false;
        }
      });
      const geometry =
        placement.kind === 'ball'
          ? new THREE.CircleGeometry(1, 48)
          : new THREE.BufferGeometry()
              .setAttribute('position', new THREE.BufferAttribute(new Float32Array(2 * 32 * 3), 3))
              .setIndex(indices);
      const outline = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>(
        geometry,
        new THREE.MeshBasicMaterial({
          transparent: true,
          opacity: 0.3,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      outline.raycast = () => {};
      outline.frustumCulled = false;
      scene.add(root, outline);
      // Preview meshes and their outline never join the saved-object pick list.
      placementShape = { identity, root, outline, meshCount };
    }
    const { root, outline, meshCount } = placementShape;
    const { object, key, kind, valid } = placement;
    if (kind === 'wall') placeWall(root, object);
    else placePart(root, object);
    outline.position.copy(root.position);
    if (kind === 'ball') {
      const r = object.radiusMeters;
      outline.position.z += GROUND * 2 - r;
      outline.scale.set(r + 0.008, r + 0.008, 1);
    } else {
      const sx = kind === 'can' ? object.radiusMeters : object.widthMeters / 2;
      const sy =
        kind === 'can'
          ? object.radiusMeters
          : (kind === 'wall' ? object.heightMeters : object.depthMeters) / 2;
      const h = kind === 'wall' ? (object.verticalHeightMeters ?? 0.1) : object.heightMeters;
      const { outline: hull, minZ } = slopedProfile(
        root.quaternion,
        sx,
        sy,
        h,
        kind === 'can',
        kind === 'wall' ? object : undefined,
      );
      const buffer = outline.geometry.getAttribute('position');
      const center = new THREE.Vector3(0, 0, h / 2).applyQuaternion(root.quaternion);
      const expansion = 1 + 0.008 / Math.min(sx, sy);
      hull.forEach((v, i) =>
        buffer.setXYZ(
          i,
          center.x + (v.x - center.x) * expansion,
          center.y + (v.y - center.y) * expansion,
          0,
        ),
      );
      buffer.needsUpdate = true;
      outline.geometry.setDrawRange(0, 3 * (hull.length - 2));
      outline.position.z += minZ + GROUND * 2;
    }
    outline.material.color.setHex(valid ? 0x227e6c : 0xd82c2c);
    placementPreview = {
      kind,
      key,
      xMeters: object.xMeters,
      yMeters: object.yMeters,
      valid,
      meshCount,
    };
  }

  const raycaster = new THREE.Raycaster();
  const pickables = [...new Set([...objects.values(), ...markingObjects])];
  const focusBounds = new THREE.Box3();
  function readFocus(key: RoboticsObjectKey, target: THREE.Vector3): number {
    const item = objects.get(key) ?? robot;
    if (key.startsWith('ball:')) {
      const ball = field.balls.find((b) => 'ball:' + b.id === key);
      if (ball) {
        target.copy(item.position);
        return 2 * ball.radiusMeters;
      }
    }
    focusBounds.setFromObject(item).getCenter(target);
    if (key.startsWith('mark-group:')) {
      for (const part of markingObjects) {
        if (objectKeys.get(part) === key) focusBounds.union(poseBounds.setFromObject(part));
      }
      focusBounds.getCenter(target);
    }
    return focusBounds.min.distanceTo(focusBounds.max);
  }

  function pickHit(point: THREE.Vector2, camera: THREE.Camera) {
    raycaster.setFromCamera(point, camera);
    const hits = raycaster.intersectObjects(pickables, true).filter((hit) => {
      for (let obj: THREE.Object3D | null = hit.object; obj; obj = obj.parent)
        if (!obj.visible) return false;
      if (!(hit.object instanceof THREE.Mesh) || hit.object.material === shadowMaterial)
        return false;
      return (
        hit.object.renderOrder < 1 ||
        (hit.point.x >= 0 && hit.point.x <= width && hit.point.y >= 0 && hit.point.y <= height)
      );
    });
    const closest = hits[0];
    if (closest && closest.object.renderOrder >= 1 && closest.object.renderOrder < START_ORDER) {
      // Overlays are drawn in document order even if their planes differ by a few millimetres.
      // Solid objects still win by depth, in the same way they occlude paint in the renderer.
      const topOverlay = hits.reduce((best, hit) => {
        return Math.abs(hit.point.z - closest.point.z) < 0.004 &&
          hit.object.renderOrder < START_ORDER &&
          hit.object.renderOrder > best.object.renderOrder
          ? hit
          : best;
      }, closest);
      hits.unshift(topOverlay);
    }
    for (const hit of hits) {
      let object: THREE.Object3D | null = hit.object;
      while (object) {
        const key = objectKeys.get(object);
        if (key) return { key, point: hit.point.clone() };
        object = object.parent;
      }
    }
    return undefined;
  }

  function pick(point: THREE.Vector2, camera: THREE.Camera): RoboticsObjectKey | undefined {
    return pickHit(point, camera)?.key;
  }

  function dispose(): void {
    clearPlacementPreview();
    strokes.clear();
    strokeInk.dispose();
    disposeDecorations();
    highlight();
    disposeStudioRobotModel(robot);
    disposeSpatialResources(scene);
  }

  return {
    scene,
    poseAssembly: (value: StudioAssemblyDocument) => updateStudioRobotPose(robot, value),
    applySnapshot,
    setPlacementPreview,
    setStroke,
    readPlacementPreview: () => placementPreview,
    previewResize,
    selectionRoot: (key: RoboticsObjectKey) => objects.get(key),
    readFocus,
    pick,
    pickHit,
    dispose,
    get robotGeometry() {
      return assembly ? readStudioRobotFit(robot)?.geometry : readRobotVisualGeometry(robot);
    },
    get studioAxles() {
      return readStudioRobotFit(robot)?.axles;
    },
  };
}

function disposeSpatialResources(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh || object instanceof THREE.Line)) return;
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material);
      if (
        (material instanceof THREE.MeshBasicMaterial ||
          material instanceof THREE.MeshStandardMaterial) &&
        material.map
      )
        textures.add(material.map);
    }
  });
  for (const texture of textures) texture.dispose();
  for (const material of materials) material.dispose();
  for (const geometry of geometries) geometry.dispose();
  root.clear();
}

/** Actual shared mesh parameters, for read-only view parity evidence in metres. */
export function readRobotVisualGeometry(robot: THREE.Group) {
  const studio = readStudioRobotFit(robot);
  if (studio) return studio.geometry;
  const deck = robot.getObjectByName('visual-chassis-deck') as THREE.Mesh<THREE.BoxGeometry>;
  const left = robot.getObjectByName('visual-wheel-left') as THREE.Mesh<THREE.CylinderGeometry>;
  const right = robot.getObjectByName('visual-wheel-right') as THREE.Mesh<THREE.CylinderGeometry>;
  const sensor = robot.getObjectByName('visual-hcsr04')!;
  return {
    bodyLengthMeters: deck.geometry.parameters.width,
    bodyWidthMeters: deck.geometry.parameters.height,
    wheelRadiusMeters: left.geometry.parameters.radiusTop,
    wheelWidthMeters: left.geometry.parameters.height,
    wheelTrackMeters: left.position.y - right.position.y,
    sensorForwardMeters: sensor.position.x,
    sensorLateralMeters: sensor.position.y,
    sensorHeadingRadians: sensor.rotation.z,
  };
}

/** Construction-local coordinates, not runtime state: only the same robot mesh. */
export function createRobotSpatialScene(
  world: RoboticsFieldGeometry,
  invalidate: () => void = () => {},
  roundRobot = false,
  assembly?: StudioAssemblyDocument,
): ReturnType<typeof createFieldSpatialScene> {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SPATIAL_FIELD_BACKGROUND);
  const robot = createRobotVisual(world.robot, invalidate, roundRobot, assembly);
  const mounts = rangeSockets(world, assembly);
  const rear = rearLineCount(world, assembly);
  if (mounts.length || rear) robot.add(rangeHardware(mounts, rear, assembly?.selected === 'round'));
  robot.name = 'robot';
  scene.add(robot);
  const contact = addMesh(
    scene,
    new THREE.CircleGeometry(1, 48),
    new THREE.MeshBasicMaterial({
      color: 0x718297,
      transparent: true,
      opacity: 0.06,
      depthWrite: false,
    }),
    0,
    0,
    0.0001,
  );
  contact.scale.set(
    world.robot.bodyLengthMeters * 0.63,
    (world.robot.wheelTrackMeters + world.robot.wheelWidthMeters) * 0.62,
    1,
  );
  contact.name = 'robot-contact-shadow';
  contact.raycast = () => {};

  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(1, -2, 3);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb8bec5, 1.65), sun);
  const bounds = new THREE.Box3().setFromObject(robot);
  return {
    scene,
    poseAssembly: (value: StudioAssemblyDocument) => updateStudioRobotPose(robot, value),
    get robotGeometry() {
      return assembly ? readStudioRobotFit(robot)?.geometry : readRobotVisualGeometry(robot);
    },
    get studioAxles() {
      return readStudioRobotFit(robot)?.axles;
    },
    applySnapshot: (state) => updateStudioRobotWheels(robot, state),
    setPlacementPreview: () => {},
    setStroke: () => {},
    readPlacementPreview: () => null,
    previewResize: () => {},
    selectionRoot: () => undefined,
    readFocus: (_key: RoboticsObjectKey, target: THREE.Vector3) => {
      bounds.setFromObject(robot);
      bounds.getCenter(target);
      return bounds.isEmpty() ? world.robot.bodyLengthMeters : bounds.min.distanceTo(bounds.max);
    },
    pick: () => undefined,
    pickHit: () => undefined,
    dispose: () => {
      disposeStudioRobotModel(robot);
      disposeSpatialResources(scene);
    },
  };
}

export function catalogViewRadius(id: string, radius: number, thumbnail: boolean) {
  if (!thumbnail) return radius * 1.15;
  const item = FIELD_CATALOG.find((candidate) => candidate.id === id);
  if (item?.kind === 'ball') {
    const r = radius / Math.sqrt(3);
    const scale =
      r <= 0.035
        ? 0.63 + 0.18 * THREE.MathUtils.clamp((r - 0.02) / 0.015, 0, 1)
        : r <= 0.11
          ? 0.81 + 0.1 * THREE.MathUtils.clamp((r - 0.035) / 0.075, 0, 1)
          : 0.91 + 0.09 * THREE.MathUtils.clamp((r - 0.11) / 0.011, 0, 1);
    return Math.max(0.024, (radius * 0.72) / scale) * 1.06;
  }
  const framing = item?.studio ? 1.06 : 1.15;
  return Math.max(/^foam-(20|30|50)$/.test(id) ? 0.044 : 0.002, radius) * framing;
}
// The catalogue keeps independent stills, but never allocates a WebGL context
// per card. Copy the completed frame immediately, before the next card renders.
function openThumbnailSurface() {
  const renderer = studioRenderer(document.createElement('canvas'), {
    alpha: true,
    lowPower: true,
  });
  const listeners = new Set<() => void>();
  const restored = () => listeners.forEach((draw) => draw());
  renderer.domElement.addEventListener('webglcontextrestored', restored);
  return { renderer, listeners, restored };
}
let thumbnailSurface: ReturnType<typeof openThumbnailSurface> | undefined;
function catalogRenderer(canvas: HTMLCanvasElement, thumbnail: boolean, redraw: () => void) {
  const context = thumbnail ? canvas.getContext('2d') : null;
  const shared = context ? (thumbnailSurface ??= openThumbnailSurface()) : null;
  const renderer = shared?.renderer ?? studioRenderer(canvas, { alpha: true });
  shared?.listeners.add(redraw);
  if (!(renderer instanceof StudioCpuRenderer)) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
  }
  canvas.dataset.studioRenderer = renderer instanceof StudioCpuRenderer ? 'cpu' : 'webgl';
  return {
    renderer,
    copy() {
      if (!context) return;
      const frame = renderer.domElement;
      if (canvas.width !== frame.width) canvas.width = frame.width;
      if (canvas.height !== frame.height) canvas.height = frame.height;
      context.globalCompositeOperation = 'copy';
      context.drawImage(frame, 0, 0);
    },
    release() {
      if (shared) {
        shared.listeners.delete(redraw);
        if (shared.listeners.size) return;
        renderer.domElement.removeEventListener('webglcontextrestored', shared.restored);
        thumbnailSurface = undefined;
      }
      renderer.dispose();
      queueMicrotask(() => {
        if ((shared || !canvas.isConnected) && !(renderer instanceof StudioCpuRenderer))
          renderer.forceContextLoss();
      });
    },
  };
}

/** Use the same meshes, finish and proportions as the field, including the
 * labelled football panels and aluminium rims. Only one preview is live. */
export function createCatalogViewport(
  canvas: HTMLCanvasElement,
  item: (typeof FIELD_CATALOG)[number],
  thumbnail = false,
) {
  const stage = new THREE.Scene();
  const origin = { xMeters: 0, yMeters: 0 };
  const subject =
    item.kind === 'wall'
      ? createWall(buildCatalogWall(item.id, origin, item))
      : item.kind === 'ball'
        ? createBall(buildCatalogBall(item.id, origin, item))
        : createBody(buildCatalogBody(item.kind, item.id, origin, item));
  subject.rotation.set(
    item.tiltXRadians ?? 0,
    item.tiltYRadians ?? 0,
    item.headingRadians ?? 0,
    'ZYX',
  );
  // The Studio silhouette follows the moving shell, even on the rounded rim.
  if (item.kind === 'can') addModelEdges(subject, { opacity: 0.68, threshold: 26 });
  else accentEdges(subject);
  const bounds = new THREE.Box3().setFromObject(subject);
  const target = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  // Same 32-degree perspective, framing and spin as the v29 component preview.
  const radius = Math.max(0.002, size.length() / 2);
  const extent = catalogViewRadius(item.id, radius, thumbnail);
  const pivot = new THREE.Group();
  subject.position.sub(target);
  pivot.add(subject);
  const sky = new THREE.HemisphereLight(0xffffff, 0xbac4d2, 2);
  sky.position.copy(BODY_Z);
  const sun = new THREE.DirectionalLight(0xfffaf3, 2.5);
  sun.position.set(2, -2, 3);
  const fill = new THREE.DirectionalLight(0xe3ebf7, 1);
  fill.position.set(-2, 2, 1);
  stage.add(sky, sun, fill, pivot);
  const camera = new THREE.PerspectiveCamera(32, 1, 0.0001, 20);
  camera.up.set(0, 0, 1);
  let azimuth = Math.atan2(1.25, 1.4);
  let elevation = Math.atan2(0.9, Math.hypot(1.25, 1.4));
  let spin = 0;
  const output = catalogRenderer(canvas, thumbnail, draw);
  const { renderer } = output;
  function draw() {
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    if (!width || !height || contextLost(renderer)) return;
    // Keep fine rims and pull tabs smooth on both normal and high-DPI screens.
    const ratio = thumbnail
      ? Math.min(3, Math.sqrt(140000 / (width * height)))
      : THREE.MathUtils.clamp(window.devicePixelRatio || 1, 1.5, 2);
    // Other thumbnails can change the shared backing store between turns.
    const size = renderer.domElement;
    if (
      !size ||
      size.width !== Math.floor(width * ratio) ||
      size.height !== Math.floor(height * ratio)
    ) {
      renderer.setPixelRatio(ratio);
      renderer.setSize(width, height, false);
    }
    camera.aspect = width / height;
    const half = THREE.MathUtils.degToRad(camera.fov / 2);
    const fov = Math.min(half, Math.atan(Math.tan(half) * camera.aspect));
    const distance = extent / Math.sin(fov);
    camera.near = Math.max(1e-5, radius / 50);
    camera.far = Math.max(2, distance + radius * 30);
    camera.position
      .set(
        Math.sin(azimuth) * Math.cos(elevation),
        -Math.cos(azimuth) * Math.cos(elevation),
        Math.sin(elevation),
      )
      .multiplyScalar(distance);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    if (item.kind === 'can') updateModelEdges(subject, camera);
    renderer.render(stage, camera);
    output.copy();
    canvas.dataset.angle = (azimuth + spin).toFixed(3);
  }
  let resize: ResizeObserver | undefined;
  function dispose() {
    resize?.disconnect();
    canvas.removeEventListener('webglcontextrestored', draw);
    disposeSpatialResources(subject);
    output.release();
  }
  try {
    resize = new ResizeObserver(draw);
    resize.observe(canvas);
    canvas.addEventListener('webglcontextrestored', draw);
    draw();
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    turn(seconds: number) {
      spin += Math.min(0.1, seconds) * 0.8;
      // Convert Studio's XYZ rotation from Y-up to Z-up (X, Z, -Y).
      if (item.kind === 'can')
        pivot.rotation.set(spin * (0.45 / 0.8), -Math.sin(spin * 0.65) * 0.18, spin, 'XZY');
      else pivot.rotation.z = spin;
      draw();
    },
    orbit(dx: number, dy: number) {
      azimuth -= dx * 0.018;
      elevation = THREE.MathUtils.clamp(elevation + dy * 0.018, -1.53, 1.53);
      draw();
    },
    dispose,
  };
}
