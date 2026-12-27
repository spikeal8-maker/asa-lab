import { Plane, Quaternion, Raycaster, Vector2, Vector3, type Camera, type Object3D } from 'three';
import {
  bodyRotation,
  ROBOTICS_BODY_LIMITS,
  type RoboticsFieldDecoration,
  type RoboticsObjectMaterial,
  type RoboticsObjectAppearance,
  type RoboticsObjectKey,
  type RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';

// Studio v29 material colours and solid densities (kg/m³). Contact
// coefficients come from the same Lab builders as palette placement.
export const finishes = {
  plastic: ['#8eabc9', 1240],
  felt: ['#91a56c', 220],
  rubber: ['#63717d', 1100],
  foam: ['#abd8cf', 35],
  wood: ['#c9a474', 600],
  aluminium: ['#b8c7d3', 2700],
  clay: ['#b56f54', 1800],
  paper: ['#d6c3a0', 700],
} as const satisfies Record<RoboticsObjectMaterial, readonly [string, number]>;

// Inputs are outside dimensions in metres. Infill occupies only the cavity.
export function fieldMaterialMass(
  appearance: RoboticsObjectAppearance,
  w: number,
  d: number,
  h: number,
) {
  const { material, variantId } = appearance;
  const t = Math.min(
    (appearance.shellMm ?? (material === 'paper' ? 3 : 2)) / 1000,
    w / 2,
    d / 2,
    h / 2,
  );
  const inside = (x: number, y: number, z: number) =>
    Math.max(0, x - 2 * t) * Math.max(0, y - 2 * t) * Math.max(0, z - 2 * t);
  let volume = w * d * h,
    inner = inside(w, d, h);
  if (variantId === 'arch-garage') {
    const leg = Math.min(0.035, w * 0.2);
    volume = 2 * leg * d * h * 0.78 + w * d * h * 0.22;
    inner = 2 * inside(leg, d, h * 0.78) + inside(w, d, h * 0.22);
  } else if (variantId === 'ramp-30' || variantId === 'hill-30') {
    const perimeter =
      variantId === 'hill-30' ? d + 2 * Math.hypot(h, d / 2) : d + h + Math.hypot(h, d);
    volume /= 2;
    inner =
      ((Math.max(0, w - 2 * t) * d * h) / 2) * Math.max(0, 1 - (t * perimeter) / (d * h)) ** 2;
  }
  const fill =
    material === 'plastic' ? (appearance.infillPercent ?? 20) / 100 : material === 'paper' ? 0 : 1;
  return Number(
    ((volume - Math.min(volume, inner) * (1 - fill)) * finishes[material][1]).toFixed(9),
  );
}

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
  return ['wall-board', 'block-wood', 'platform-30', 'ramp-30', 'hill-30', 'arch-garage'].includes(
    id,
  );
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
  if (wall) size = [wall.widthMeters, wall.heightMeters, wall.verticalHeightMeters ?? 0.087];
  else if (body?.kind === 'box') size = [body.widthMeters, body.depthMeters, body.heightMeters];
  else return;
  const orientation = body
    ? new Quaternion(...bodyRotation(body))
    : new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), wall?.headingRadians ?? 0);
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

export function cornerPositions(frame: HandleFrame, size: Size, touch: boolean) {
  const { root, width, height, camera } = frame;
  const project = (point: Vector3) =>
    new Vector2(((1 + point.x) * width) / 2, ((1 - point.y) * height) / 2);
  const origin = project(root.position.clone().project(camera));
  const placed: Vector2[] = [];
  const radius = touch ? 22 : 15;
  return imageGrips.map((grip) => {
    const vertex = new Vector3((grip.x * size[0]) / 2, (grip.y * size[1]) / 2, 0)
      .multiply(root.scale)
      .applyQuaternion(root.quaternion)
      .add(root.position)
      .project(camera);
    if (Math.abs(vertex.z) > 1) return null;
    const point = project(vertex),
      direction = point.clone().sub(origin).normalize();
    if (!direction.lengthSq()) return null;
    for (
      let i = 0;
      i < 6 &&
      (point.distanceTo(origin) < 1.55 * radius ||
        placed.some((p) => p.distanceTo(point) < radius * 2));
      i++
    )
      point.addScaledVector(direction, radius);
    placed.push(point);
    return { point, cursor: direction.x * direction.y > 0 ? 'nwse-resize' : 'nesw-resize' };
  });
}
export function gripCenter(root: Object3D, size: Size) {
  return new Vector3(0, 0, (size[2] * root.scale.z) / 2)
    .applyQuaternion(root.quaternion)
    .add(root.position);
}

export function gripPositions(frame: HandleFrame, size: Size, touch: boolean) {
  const { camera, root, width, height } = frame;
  const center = gripCenter(root, size);
  const project = (point: Vector3) => {
    const p = point.project(camera);
    return new Vector2(((p.x + 1) * width) / 2, ((1 - p.y) * height) / 2);
  };
  const origin = project(center.clone());
  const placed: Vector2[] = [];
  const radius = touch ? 22 : 15;
  return fieldGrips.map((grip) => {
    const normal = gripAxis(grip, root.quaternion);
    const half = (root.scale.getComponent(grip.axis) * size[grip.axis]) / 2;
    const face = center.clone().addScaledVector(normal, half);
    if (Math.abs(face.clone().project(camera).z) > 1) return null;
    const offset = project(face).sub(origin);
    const extent = offset.length();
    // An end-on axis has no usable drag direction, e.g. height from above.
    if (!(extent > 0.5)) return null;
    const direction = offset.normalize();
    let distance = Math.max(extent + 10, radius * 1.65);
    const point = origin.clone().addScaledVector(direction, distance);
    for (let n = 0; n < 6 && placed.some((p) => p.distanceTo(point) < 2 * radius); n++) {
      distance += radius;
      point.copy(origin).addScaledVector(direction, distance);
    }
    placed.push(point);
    return {
      point,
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
  if (mark && mark.kind !== 'area')
    return (
      mark.groupPivot ?? {
        xMeters: (mark.start.xMeters + mark.end.xMeters) / 2,
        yMeters: (mark.start.yMeters + mark.end.yMeters) / 2,
      }
    );
  return undefined;
}
