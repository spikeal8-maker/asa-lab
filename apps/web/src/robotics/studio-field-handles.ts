import {
  PerspectiveCamera,
  Plane,
  Quaternion,
  Raycaster,
  Vector2,
  Vector3,
  type Camera,
  type Object3D,
} from 'three';
import {
  bodyRotation,
  terrainPivot,
  ROBOTICS_BODY_LIMITS,
  type RoboticsFieldDecoration,
  type RoboticsObjectKey,
  type RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';

import { fieldMaterialMass } from './studio-field-items';
export { finishes, fieldMaterialMass } from './studio-field-items';

export const fieldGrips = [
  { axis: 0, sign: -1, label: 'Ширина слева' },
  { axis: 0, sign: 1, label: 'Ширина справа' },
  { axis: 1, sign: -1, label: 'Длина спереди' },
  { axis: 1, sign: 1, label: 'Длина сзади' },
  { axis: 2, sign: 1, label: 'Высота' },
] as const;
export const imageGrips = [
  { x: -1, y: 1, label: 'Верхний левый угол' },
  { x: 1, y: 1, label: 'Верхний правый угол' },
  { x: -1, y: -1, label: 'Нижний левый угол' },
  { x: 1, y: -1, label: 'Нижний правый угол' },
] as const;
export type ImageGrip = (typeof imageGrips)[number];
export type FieldGrip = (typeof fieldGrips)[number];
type Size = [number, number, number];
export type FieldResize = {
  key: RoboticsObjectKey;
  size: Size;
  scale: Vector3;
  shift: Vector3;
  world: RoboticsWorldDocument;
};
export interface HandleFrame {
  camera: Camera;
  root: Object3D;
  width: number;
  height: number;
}
export interface HandleLayer {
  draw: (frame: HandleFrame | null) => void;
  cancel: () => void;
}

export function editableDimensions(id: string) {
  return [
    'wall-board',
    'block-wood',
    'platform-30',
    'pedestal-10',
    'ramp-30',
    'hill-30',
    'arch-garage',
  ].includes(id);
}

export function gripAxis(grip: FieldGrip, orientation: Quaternion) {
  return new Vector3().setComponent(grip.axis, grip.sign).applyQuaternion(orientation);
}

export function fieldResizeTarget(world: RoboticsWorldDocument, key: RoboticsObjectKey) {
  const field = world.field;
  const wall = field.obstacles.find((w) => key === 'wall:' + w.id);
  const body = field.bodies?.find((b) => key === 'body:' + b.id);
  const image = field.visuals?.find((item) => key === 'decoration:' + item.id);
  if (image)
    return {
      key,
      size: [image.widthMeters, image.heightMeters, 0] as Size,
      orientation: new Quaternion().setFromAxisAngle(
        new Vector3(0, 0, 1),
        image.rotationRadians ?? 0,
      ),
      image,
      world,
      wall: undefined,
      body: undefined,
    };
  const item = wall ?? body;
  if (
    !item ||
    item.editLocked ||
    (item.appearance && !editableDimensions(item.appearance.variantId))
  )
    return;
  let size: Size;
  if (wall) size = [wall.widthMeters, wall.heightMeters, wall.verticalHeightMeters ?? 0.1];
  else if (body?.kind === 'box') size = [body.widthMeters, body.depthMeters, body.heightMeters];
  else return;
  const orientation = new Quaternion(...bodyRotation(item));
  return { key, size, orientation, wall, body, world, image: undefined };
}

export type FieldTarget = NonNullable<ReturnType<typeof fieldResizeTarget>>;
export function resizeFromFace(
  target: FieldTarget,
  grip: FieldGrip,
  travel: number,
  snap: boolean,
): FieldResize | null {
  if (!Number.isFinite(travel) || Math.abs(travel) < 1e-7) return null;
  if (target.image) return null;
  const { key, world, wall, body, orientation } = target;
  const i = grip.axis;
  const old = target.size[i];
  const limits = [
    ROBOTICS_BODY_LIMITS.widthMeters,
    wall ? { min: 0.01, max: 1 } : ROBOTICS_BODY_LIMITS.depthMeters,
    ROBOTICS_BODY_LIMITS.heightMeters,
  ] as const;
  const { min, max } = limits[i];
  // Size snapping uses centimetres like Studio, independently of the placement grid.
  const units = snap ? 100 : 1000;
  const size: Size = [...target.size];
  size[i] = Math.min(
    Math.max(max, old),
    Math.max(Math.min(min, old), Math.round((old + travel) * units) / units),
  );
  const change = size[i] - old;
  if (Math.abs(change) < 1e-7) return null;
  const scale = new Vector3(1, 1, 1).setComponent(i, size[i] / old);
  const axis = gripAxis(grip, orientation);
  const shift = axis.clone().multiplyScalar(change / 2);
  // Z is derived from the support plane. Even a tilted box must stay on it.
  shift.z = (Math.abs(axis.z) * change) / 2;
  const [width, depth, height] = size;
  const mass = body?.massKg ?? wall?.massKg;
  const finish = body?.appearance ?? wall?.appearance;
  const massKg =
    mass === undefined
      ? undefined
      : finish?.massMode === 'manual'
        ? mass
        : finish?.massMode === 'auto'
          ? fieldMaterialMass(finish, width, depth, height)
          : Number(((mass * size[i]) / old).toFixed(9));
  const field = world.field;
  const next = wall
    ? {
        ...field,
        obstacles: field.obstacles.map((w) =>
          w !== wall
            ? w
            : {
                ...w,
                widthMeters: width,
                heightMeters: depth,
                verticalHeightMeters: height,
                xMeters: w.xMeters + shift.x + (w.widthMeters - width) / 2,
                yMeters: w.yMeters + shift.y + (w.heightMeters - depth) / 2,
                ...(massKg === undefined ? {} : { massKg }),
              },
        ),
      }
    : {
        ...field,
        bodies: field.bodies!.map((b) =>
          b !== body || b.kind !== 'box'
            ? b
            : {
                ...b,
                widthMeters: width,
                depthMeters: depth,
                heightMeters: height,
                xMeters: b.xMeters + shift.x,
                yMeters: b.yMeters + shift.y,
                massKg: massKg!,
              },
        ),
      };
  if (wall) {
    const updated = next.obstacles.find((item) => item.id === wall.id)!;
    shift.z = terrainPivot(updated).z - terrainPivot(wall).z;
  }
  return { key, world: { ...world, field: next }, size, scale, shift };
}

/** Closest point of the viewing ray and the object's local face normal.
 * Unlike a pixel multiplier this also works in a foreshortened perspective. */
export function axisCoordinate(
  camera: Camera,
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  center: Vector3,
  axis: Vector3,
  x: number,
  y: number,
) {
  if (!(rect.width > 0 && rect.height > 0)) return null;
  const caster = new Raycaster();
  caster.setFromCamera(
    new Vector2((2 * (x - rect.left)) / rect.width - 1, 1 - (2 * (y - rect.top)) / rect.height),
    camera,
  );
  const { origin, direction } = caster.ray;
  const cosine = axis.dot(direction);
  const denominator = 1 - cosine * cosine;
  if (denominator < 1e-4) return null;
  origin.sub(center);
  const value = (axis.dot(origin) - cosine * direction.dot(origin)) / denominator;
  return Number.isFinite(value) ? value : null;
}

export function planePoint(
  camera: Camera,
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  z: number,
  x: number,
  y: number,
) {
  if (!(rect.width > 0 && rect.height > 0)) return null;
  const caster = new Raycaster();
  caster.setFromCamera(
    new Vector2((2 * (x - rect.left)) / rect.width - 1, 1 - (2 * (y - rect.top)) / rect.height),
    camera,
  );
  return caster.ray.intersectPlane(new Plane(new Vector3(0, 0, 1), -z), new Vector3());
}

// Keep the opposite corner invariant even when the image is rotated. Delta
// comes from the pointer, not from the offset of its larger touch hit area.
export function resizeFromCorner(
  target: FieldTarget,
  grip: ImageGrip,
  delta: Vector3,
  snap: boolean,
  aspect: boolean,
): FieldResize | null {
  const { image, world, orientation, key } = target;
  if (!image || !Number.isFinite(delta.x + delta.y)) return null;
  const local = delta.clone().applyQuaternion(orientation.clone().invert());
  const w = image.widthMeters,
    h = image.heightMeters;
  const field = world.field;
  const unit = snap ? 100 : 1000;
  const step = (v: number) => Math.round(v * unit) / unit;
  const min = image.kind === 'image' ? Math.min(0.05, w, h) : 0.02;
  let width = Math.max(min, Math.min(field.widthMeters, step(w + grip.x * local.x)));
  let height = Math.max(min, Math.min(field.heightMeters, step(h + grip.y * local.y)));
  if (aspect || image.kind === 'circle') {
    // A stationary axis must not prevent a proportional shrink. Pick the
    // dominant relative drag before snapping, including keyboard nudges.
    const ratio = Math.abs(local.x / w) >= Math.abs(local.y / h) ? width / w : height / h;
    const scale = Math.min(
      field.widthMeters / w,
      field.heightMeters / h,
      Math.max(min / w, min / h, ratio),
    );
    width = w * scale;
    height = h * scale;
  }
  if (Math.abs(width - w) + Math.abs(height - h) < 1e-8) return null;
  const shift = new Vector3(
    (grip.x * (width - w)) / 2,
    (grip.y * (height - h)) / 2,
    0,
  ).applyQuaternion(orientation);
  const nearZero = (v: number) => (Math.abs(v) < 1e-10 ? 0 : v);
  const next: RoboticsFieldDecoration = {
    ...image,
    widthMeters: width,
    heightMeters: height,
    xMeters: nearZero(image.xMeters + shift.x + (w - width) / 2),
    yMeters: nearZero(image.yMeters + shift.y + (h - height) / 2),
  };
  return {
    key,
    shift,
    scale: new Vector3(width / w, height / h, 1),
    size: [width, height, 0],
    world: {
      ...world,
      field: { ...field, visuals: field.visuals!.map((v) => (v === image ? next : v)) },
    },
  };
}

// Studio v29 sizes its world-space markers for a nominal five-pixel radius.
// Use the active camera projection, including the orthographic views in Lab.
export function gripRadius({ camera, height }: HandleFrame, center: Vector3) {
  const distance = camera instanceof PerspectiveCamera ? camera.position.distanceTo(center) : 1;
  const unit = (2 * distance) / (camera.projectionMatrix.elements[5] * Math.max(height, 100));
  return Math.max(0.0025, Math.min(0.018, 5 * unit));
}

function projectGrip({ camera, width, height }: HandleFrame, position: Vector3, radius: number) {
  const p = position.applyMatrix4(camera.matrixWorldInverse);
  const depth = camera instanceof PerspectiveCamera ? -p.z : 1;
  p.applyMatrix4(camera.projectionMatrix);
  if (!(depth > 0 && Math.abs(p.z) <= 1)) return null;
  const point = new Vector2(((1 + p.x) * width) / 2, ((1 - p.y) * height) / 2);
  const diameter = (1.2 * radius * camera.projectionMatrix.elements[5] * height) / depth;
  return { point, diameter };
}

export function cornerPositions(frame: HandleFrame, size: Size) {
  const { root } = frame;
  const radius = gripRadius(frame, root.position);
  const origin = projectGrip(frame, root.position.clone(), radius);
  return imageGrips.map((grip) => {
    const vertex = new Vector3((grip.x * size[0]) / 2, (grip.y * size[1]) / 2, 0)
      .multiply(root.scale)
      .applyQuaternion(root.quaternion)
      .add(root.position);
    const pos = projectGrip(frame, vertex, radius);
    if (!origin || !pos) return null;
    const direction = pos.point.clone().sub(origin.point);
    return { ...pos, cursor: direction.x * direction.y > 0 ? 'nwse-resize' : 'nesw-resize' };
  });
}
export function gripCenter(root: Object3D, size: Size) {
  return new Vector3(0, 0, (size[2] * root.scale.z) / 2)
    .applyQuaternion(root.quaternion)
    .add(root.position);
}

export function gripPositions(frame: HandleFrame, size: Size) {
  const { root } = frame;
  const center = gripCenter(root, size);
  const radius = gripRadius(frame, center);
  const origin = projectGrip(frame, center.clone(), radius);
  return fieldGrips.map((grip) => {
    const normal = gripAxis(grip, root.quaternion);
    const half = (root.scale.getComponent(grip.axis) * size[grip.axis]) / 2;
    const marker = center.clone().addScaledVector(normal, half + radius * 1.7);
    const pos = projectGrip(frame, marker, radius);
    if (!origin || !pos) return null;
    const direction = pos.point.clone().sub(origin.point);
    // End-on faces have no useful screen drag direction, e.g. height from above.
    if (!(direction.lengthSq() > 0.25)) return null;
    direction.normalize();
    return {
      ...pos,
      cursor:
        Math.abs(direction.x) > 0.88
          ? 'ew-resize'
          : Math.abs(direction.y) > 0.88
            ? 'ns-resize'
            : direction.x * direction.y > 0
              ? 'nwse-resize'
              : 'nesw-resize',
    };
  });
}

// Split overlapping hit areas at their perpendicular bisectors. Each pointer
// selects the nearest marker, without moving its dot or covering the object
// centre. The coordinates are relative to the centre of a 44px touch target.
export function gripHitArea(point: Vector2, neighbours: readonly Vector2[]) {
  const r = 22;
  let polygon = [new Vector2(-r, -r), new Vector2(r, -r), new Vector2(r, r), new Vector2(-r, r)];
  for (const other of neighbours) {
    const delta = other.clone().sub(point);
    const limit = delta.lengthSq() / 2;
    if (limit === 0 || limit >= r * (Math.abs(delta.x) + Math.abs(delta.y))) continue;
    const clipped: Vector2[] = [];
    polygon.forEach((a, i) => {
      const b = polygon[(i + 1) % polygon.length];
      const da = a.dot(delta) - limit,
        db = b.dot(delta) - limit;
      if (da <= 0) clipped.push(a);
      if (da <= 0 !== db <= 0) clipped.push(a.clone().lerp(b, da / (da - db)));
    });
    polygon = clipped;
  }
  return (
    'polygon(' +
    polygon
      .map(({ x, y }) => 'calc(50% + ' + x.toFixed(2) + 'px) calc(50% + ' + y.toFixed(2) + 'px)')
      .join(',') +
    ')'
  );
}

// The widened paths can overlap on touch screens. Compare the actual projected
// segments instead of letting the last SVG path take all three axes.
export function nearestRing(point: Vector2, paths: readonly (Vector2 | null)[][]) {
  let nearest = -1;
  let distance = Infinity;
  const edge = new Vector2(),
    local = new Vector2();
  paths.forEach((path, index) => {
    for (let n = 1; n < path.length; ++n) {
      const a = path[n - 1],
        b = path[n];
      if (!a || !b) continue;
      edge.subVectors(b, a);
      local.subVectors(point, a);
      const t = Math.min(1, Math.max(0, local.dot(edge) / (edge.lengthSq() || 1)));
      const d = local.addScaledVector(edge, -t).lengthSq();
      if (d < distance) {
        nearest = index;
        distance = d;
      }
    }
  });
  return nearest;
}

// Keep the current corner while there is space. This matters when an orbit
// crosses the centre of a phone, or the user's fingers would lose the card.
export function fieldCardCorner(
  width: number,
  height: number,
  cardWidth: number,
  cardHeight: number,
  points: readonly Vector2[],
  preferred?: string,
) {
  const x = cardWidth + 12,
    y = cardHeight + 12;
  const corners = [
    { key: 'ne', left: width - x, top: 0 },
    { key: 'nw', left: 0, top: 0 },
    { key: 'se', left: width - x, top: height - y },
    { key: 'sw', left: 0, top: height - y },
  ];
  const score = (corner: (typeof corners)[number]) =>
    points.reduce(
      (hits, p) =>
        hits +
        Number(
          p.x >= corner.left - 16 &&
            p.x <= corner.left + x + 16 &&
            p.y >= corner.top - 16 &&
            p.y <= corner.top + y + 16,
        ),
      0,
    );
  const current = corners.find((c) => c.key === preferred) ?? corners[0]!;
  return corners.reduce((best, c) => (score(c) < score(best) ? c : best), current).key;
}

export function fieldTurn(dx: number, alt: boolean, shift: boolean) {
  const delta = dx * 0.012;
  const step = shift ? Math.PI / 2 : Math.PI / 12;
  return alt ? delta : Math.round(delta / step) * step;
}

export function fieldPivot(world: RoboticsWorldDocument, key: RoboticsObjectKey) {
  if (key === 'robot') return world.initialPose;
  const { field } = world;
  if (key.startsWith('body:')) return field.bodies?.find((b) => key === 'body:' + b.id);
  if (key.startsWith('ball:')) {
    const ball = field.balls.find((b) => key === 'ball:' + b.id);
    if (ball) return { xMeters: ball.xMeters, yMeters: ball.yMeters };
    return;
  }
  const shape = key.startsWith('wall:')
    ? field.obstacles.find((w) => key === 'wall:' + w.id)
    : field.visuals?.find((v) => key === 'decoration:' + v.id);
  if (shape)
    return {
      xMeters: shape.xMeters + shape.widthMeters / 2,
      yMeters: shape.yMeters + shape.heightMeters / 2,
    };
  const mark = field.floorMarks.find(
    (item) => key === (item.groupId ? 'mark-group:' + item.groupId : 'mark:' + item.id),
  );
  if (mark?.kind === 'area' && mark.zone && mark.zone.role !== 'checkpoint')
    return {
      xMeters: mark.xMeters + mark.widthMeters / 2,
      yMeters: mark.yMeters + mark.heightMeters / 2,
    };
  if (mark && mark.kind !== 'area')
    return (
      mark.groupPivot ?? {
        xMeters: (mark.start.xMeters + mark.end.xMeters) / 2,
        yMeters: (mark.start.yMeters + mark.end.yMeters) / 2,
      }
    );
  return undefined;
}
