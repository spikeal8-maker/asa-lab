import {
  BufferAttribute,
  BufferGeometry,
  type Camera,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Vector3,
} from 'three';
import { terrainHeight, type RoboticsRectObstacle } from '@asa-lab/robotics/world-document';
import type { RoboticsWorldState } from './world';

const capacity = 800;
const blue = 0x278ccc;

// A one-pixel LineSegments loses entire runs on the CPU when successive 5 mm
// samples project to < 0.55 pixels. Both renderers use the same connected strip,
// with the Studio contrast border, tested against the scene's real depth.
export function createFieldTrail(walls: readonly RoboticsRectObstacle[], clearance: number) {
  const group = new Group();
  group.name = 'robot-trail';
  const triangles = new Uint16Array((capacity - 1) * 6);
  const indices = new BufferAttribute(triangles, 1).setUsage(DynamicDrawUsage);
  function strip(name: string, color: number, opacity: number, order: number) {
    const position = new BufferAttribute(new Float32Array(capacity * 6), 3).setUsage(
      DynamicDrawUsage,
    );
    const geometry = new BufferGeometry().setAttribute('position', position).setIndex(indices);
    geometry.setDrawRange(0, 0);
    const mesh = new Mesh(
      geometry,
      new MeshBasicMaterial({
        color,
        opacity,
        side: DoubleSide,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    mesh.name = name;
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    group.add(mesh);
    return { position, mesh };
  }
  const border = strip('robot-motion-trace-contrast', 0xffffff, 0.86, 204);
  const ink = strip('robot-motion-trace', blue, 0.92, 205);

  // The runtime clones samples for each observation. Compare values, not array
  // identities, so a stopped rover does not re-upload the same geometry.
  const path = new Float64Array(capacity * 3);
  const starts = new Uint8Array(capacity);
  let count = 0,
    dirty = true;
  function update(state: RoboticsWorldState | undefined, visible: boolean) {
    group.visible = visible;
    if (!visible) return;
    const points = state?.trail ?? [];
    const size = Math.min(points.length, capacity);
    const pen = !!state?.penTrace;
    if (count !== size || border.mesh.visible === pen) dirty = true;
    border.mesh.visible = !pen;
    ink.mesh.material.color.setHex(pen ? 0xb15416 : blue);
    count = size;
    for (let i = 0; i < count; i++) {
      const p = points[points.length - count + i]!;
      const j = i * 3,
        x = p.xMeters,
        y = p.yMeters;
      const z = (p.surfaceZMeters ?? (pen ? 0 : terrainHeight(walls, x, y))) + clearance;
      const dz = Math.abs(z - path[j - 1]!);
      // Do not span disjoint levels with a vertical line when falling off a deck.
      const split =
        i === 0 ||
        p.penStart ||
        (dz > 0.002 && dz > 0.002 + 2 * Math.hypot(x - path[j - 3]!, y - path[j - 2]!));
      const start = split ? 1 : 0;
      if (x !== path[j] || y !== path[j + 1] || z !== path[j + 2] || starts[i] !== start)
        dirty = true;
      path[j] = x;
      path[j + 1] = y;
      path[j + 2] = z;
      starts[i] = start;
    }
    if (!dirty) return;
    let length = 0;
    for (let i = 1; i < count; i++) {
      if (starts[i]) continue;
      const n = 2 * i;
      triangles[length++] = n - 2;
      triangles[length++] = n - 1;
      triangles[length++] = n;
      triangles[length++] = n;
      triangles[length++] = n - 1;
      triangles[length++] = n + 1;
    }
    indices.needsUpdate = true;
    ink.mesh.geometry.setDrawRange(0, length);
    border.mesh.geometry.setDrawRange(0, length);
  }

  const previous = new Matrix4(),
    projection = new Matrix4();
  const point = new Vector3(),
    tangent = new Vector3(),
    before = new Vector3();
  const offset = new Vector3(),
    right = new Vector3(),
    up = new Vector3();
  let viewWidth = 0,
    viewHeight = 0;
  function prepare(camera: Camera, width: number, height: number) {
    if (!group.visible || count < 2 || width <= 0 || height <= 0) return;
    camera.updateMatrixWorld();
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (!dirty && previous.equals(projection) && width === viewWidth && height === viewHeight)
      return;
    previous.copy(projection);
    viewWidth = width;
    viewHeight = height;
    dirty = false;
    // Expand perpendicular to the projected path, in the camera plane. No
    // depth bias or draw-through. A deck hides the run below it from above.
    const m = camera.projectionMatrix.elements;
    const sx = m[0] * width;
    const sy = m[5] * height;
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    up.setFromMatrixColumn(camera.matrixWorld, 1);
    for (let i = 0; i < count; i++) {
      const j = i * 3;
      point.fromArray(path, j).applyMatrix4(camera.matrixWorldInverse);
      before.fromArray(path, starts[i] ? j : j - 3);
      tangent
        .fromArray(path, i + 1 === count || starts[i + 1] ? j : j + 3)
        .sub(before)
        .transformDirection(camera.matrixWorldInverse);
      const w = m[11] * point.z + m[15];
      const dw = m[11] * tangent.z;
      const dx = sx * (w * tangent.x - dw * point.x);
      const dy = sy * (w * tangent.y - dw * point.y);
      const length = Math.hypot(dx, dy);
      offset
        .copy(right)
        .multiplyScalar(((length ? -dy / length : 1) * w) / sx)
        .addScaledVector(up, ((length ? dx / length : 0) * w) / sy);
      const x = path[j]!,
        y = path[j + 1]!,
        z = path[j + 2]!;
      for (const layer of layers) {
        const { position, pixels } = layer;
        position.setXYZ(i * 2, x - pixels * offset.x, y - pixels * offset.y, z - pixels * offset.z);
        position.setXYZ(
          i * 2 + 1,
          x + pixels * offset.x,
          y + pixels * offset.y,
          z + pixels * offset.z,
        );
      }
    }
    ink.position.needsUpdate = true;
    border.position.needsUpdate = true;
  }
  const layers = [
    { position: ink.position, pixels: 1.8 },
    { position: border.position, pixels: 3.5 },
  ];
  return { group, update, prepare };
}
