import * as THREE from 'three';
import type { RoboticsObjectAppearance } from '@asa-lab/robotics/world-document';

// Studio v29, field-appearance-v11. All spans are in metres; cache only CPU
// texels so one disposed viewport cannot release another viewport's maps.
const pixels = new Map<string, Uint8Array>();
function noise(x: number, y: number, seed: number) {
  const value = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return value - Math.floor(value);
}
function cloud(x: number, y: number, seed: number) {
  const u = Math.floor(x),
    v = Math.floor(y);
  const s = THREE.MathUtils.smoothstep(x - u, 0, 1),
    t = THREE.MathUtils.smoothstep(y - v, 0, 1);
  const row = (j: number) => THREE.MathUtils.lerp(noise(u, j, seed), noise(u + 1, j, seed), s);
  return THREE.MathUtils.lerp(row(v), row(v + 1), t);
}
function pebble(x: number, y: number) {
  const j = Math.floor(y),
    shifted = x + (j % 2) * 0.5,
    i = Math.floor(shifted);
  const u = shifted - i - 0.5 + (noise(i, j, 41) - 0.5) * 0.28;
  const v = y - j - 0.5 + (noise(i, j, 43) - 0.5) * 0.28;
  const edge = THREE.MathUtils.smoothstep(
    Math.hypot(u, v * 1.08),
    0.29 + noise(i, j, 47) * 0.04,
    0.47,
  );
  return 0.74 + (1 - edge) * (0.24 - 0.12 * u - 0.1 * v) + (noise(i, j, 45) - 0.5) * 0.055;
}
const bumps = {
  wood: 0.00012,
  plastic: 0.00006,
  pvc: 0.00006,
  ceramic: 0.000018,
  rubber: 0.00016,
  felt: 0.00028,
  foam: 0.00016,
  aluminium: 0.000025,
  paper: 0.00005,
  clay: 0.00013,
};
const roughness = {
  wood: 0.82,
  plastic: 0.58,
  pvc: 0.48,
  ceramic: 0.28,
  rubber: 0.91,
  felt: 1,
  foam: 0.96,
  aluminium: 0.34,
  paper: 0.96,
  clay: 0.93,
};
export function studioSurface(
  { material, variantId, color }: RoboticsObjectAppearance,
  width: number,
  height: number,
) {
  const basket = variantId === 'ball-basketball-7' && material === 'rubber';
  const tennis = variantId === 'ball-tennis' && material === 'felt';
  const painted = variantId.startsWith('can-') && material === 'aluminium';
  const moulded =
    variantId === 'ball-table-tennis' ||
    variantId === 'ball-pool-50' ||
    variantId === 'ball-pool-70';
  const size = basket ? 512 : tennis || moulded ? 256 : 128;
  const pattern = basket ? 'basketball' : tennis ? 'tennis' : painted ? 'can-painted' : material;
  const key = [pattern, color, width, height, moulded].join(':');
  let data = pixels.get(key);
  if (!data) {
    data = new Uint8Array(4 * size * size);
    const rgb = new THREE.Color(basket ? '#d97831' : color).convertLinearToSRGB();
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const u = x / size,
          v = y / size,
          s = u * width,
          t = v * height;
        const grain = noise(x, y, 7) - 0.5;
        let light = 1;
        switch (material) {
          case 'felt':
            light += grain * 0.11 + (cloud(x / 5, y / 5, 19) - 0.5) * 0.035;
            if (Math.abs(Math.sin((x + y * 0.7) * 2.9)) > 0.96) light += 0.035;
            if (tennis) light *= 1 + grain * 0.045;
            break;
          case 'rubber': {
            if (basket) light = pebble(s / 0.0024, t / 0.0024) + grain * 0.025;
            else {
              const row = t / 0.0016,
                col = s / 0.0016 + (Math.floor(row) % 2) * 0.5;
              light =
                0.985 +
                Math.max(0, 1 - Math.hypot((col % 1) - 0.5, (row % 1) - 0.5) * 2.1) * 0.045 +
                grain * 0.025;
            }
            break;
          }
          case 'aluminium':
            light += (noise(0, y, 2) - 0.5) * 0.032 + grain * 0.012;
            if (painted)
              light *=
                Math.abs(v - 0.5) > 0.34 ? 1.045 : 1 + (cloud(u * 8, v * 2, 21) - 0.5) * 0.018;
            break;
          case 'wood': {
            const knot = (cloud(s * 13, t * 9, 11) - 0.5) * 1.4;
            light +=
              (cloud(s * 760 + knot, t * 7, 3) - 0.5) * 0.075 +
              (cloud(s * 90, t * 12, 4) - 0.5) * 0.065 +
              grain * 0.016;
            break;
          }
          case 'ceramic':
            light += grain * 0.004;
            break;
          case 'pvc':
          case 'plastic':
            light += Math.sin((t * 2 * Math.PI) / 0.00028) * 0.005 + grain * 0.015;
            break;
          case 'foam': {
            const a = s / 0.0018,
              b = t / 0.0018;
            const pore =
              Math.hypot((a % 1) - 0.5, (b % 1) - 0.5) <
              0.1 + noise(Math.floor(a), Math.floor(b), 73) * 0.13;
            light += (cloud(x / 5, y / 5, 19) - 0.5) * 0.055 + grain * 0.03 - (pore ? 0.07 : 0);
            break;
          }
          case 'paper':
            light += grain * 0.028 + (cloud(x / 5, y / 5, 19) - 0.5) * 0.018;
            break;
          case 'clay':
            light += grain * 0.075 + (cloud(x / 5, y / 5, 19) - 0.5) * 0.045;
            break;
        }
        if (moulded) {
          // Project the mould seam and the small off-axis mark onto the sphere.
          // Keep the preview, thumbnail and placed object on one pickable mesh.
          const latitude = Math.PI * ((y + 0.5) / size - 0.5);
          const phi = (2 * Math.PI * (x + 0.5)) / size;
          const z = Math.sin(latitude),
            horizontal = Math.cos(latitude);
          const seam = Math.abs(0.5 * z + Math.sqrt(0.75) * Math.sin(phi) * horizontal);
          const mark = (z - Math.cos(phi) * horizontal) * Math.SQRT1_2;
          light *= 1 - 0.19 * Math.max(0, 1 - seam / 0.018);
          if (mark > 0.9988) light *= 0.78;
        }
        const offset = (y * size + x) * 4;
        data[offset] = Math.min(255, Math.round(rgb.r * 255 * light));
        data[offset + 1] = Math.min(255, Math.round(rgb.g * 255 * light));
        data[offset + 2] = Math.min(255, Math.round(rgb.b * 255 * light));
        data[offset + 3] = 255;
      }
    if (pixels.size >= 32) pixels.delete(pixels.keys().next().value!);
    pixels.set(key, data);
  }
  const map = new THREE.DataTexture(data, size, size);
  map.name = 'field-' + pattern;
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return new THREE.MeshStandardMaterial({
    map,
    bumpMap: map,
    bumpScale: basket ? 0.00032 : bumps[material],
    roughness: painted ? 0.43 : roughness[material],
    metalness: painted ? 0.18 : material === 'ceramic' ? 0.03 : material === 'aluminium' ? 0.72 : 0,
  });
}

// Flat curved channels sit on the actual shell, with a narrow rolled edge on
// both sides. Tube seams would protrude, leave gaps and inflate pick bounds.
export function ballChannel(path: THREE.Curve<THREE.Vector3>, radius: number, tennis: boolean) {
  const positions: number[] = [],
    normals: number[] = [],
    indices: number[] = [];
  const geometry = new THREE.BufferGeometry();
  const width = radius * (tennis ? 0.072 : 0.046);
  for (let i = 0; i <= 128; i++) {
    const point = path.getPoint(i / 128).normalize();
    const side = path
      .getTangent(i / 128)
      .cross(point)
      .normalize();
    for (const delta of [-0.5, -0.4, 0.4, 0.5]) {
      const normal = point
        .clone()
        .addScaledVector(side, (delta * width) / radius)
        .normalize();
      normals.push(...normal.toArray());
      positions.push(...normal.multiplyScalar(radius).toArray());
    }
  }
  for (let lane = 0; lane < 3; lane++) {
    const start = indices.length;
    for (let i = 0; i < 128; i++) {
      const a = i * 4 + lane,
        b = a + 4;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
    geometry.addGroup(start, indices.length - start, lane === 1 ? 0 : 1);
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  const colors = tennis ? [0xf0f0cf, 0xd8df9f] : [0x292723, 0x8d4e2c];
  const seam = new THREE.Mesh(
    geometry,
    colors.map(
      (color) =>
        new THREE.MeshStandardMaterial({
          color,
          roughness: tennis ? 0.98 : 0.92,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
    ),
  );
  seam.name = 'ball-seam';
  seam.position.z = radius;
  seam.raycast = () => {};
  return seam;
}
export function tennisNap(radius: number, color: THREE.ColorRepresentation) {
  const vertices: number[] = [],
    colors: number[] = [];
  const base = new THREE.Color(color),
    highlight = new THREE.Color(0xf4f5a6);
  for (let i = 0; i < 1440; i++) {
    const y = 1 - (2 * (i + 0.5)) / 1440,
      d = Math.sqrt(1 - y * y),
      a = i * Math.PI * (3 - Math.sqrt(5));
    const p = new THREE.Vector3(Math.cos(a) * d, y, Math.sin(a) * d);
    const t = new THREE.Vector3(-p.z, 0.12 * Math.sin(a * 3), p.x).normalize();
    const length = radius * (0.0025 + 0.004 * noise(i, 0, 82));
    const start = p.clone().multiplyScalar(radius - length);
    const end = p
      .addScaledVector(t, (length / radius) * 0.5)
      .normalize()
      .multiplyScalar(radius);
    vertices.push(...start.toArray(), ...end.toArray());
    const shade = base
      .clone()
      .lerp(highlight, 0.12 + noise(i, 1, 84) * 0.35)
      .toArray();
    colors.push(...shade, ...shade);
  }
  const geometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
    .setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const nap = new THREE.LineSegments(
    geometry,
    new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    }),
  );
  nap.position.z = radius;
  nap.name = 'tennis-felt-nap';
  nap.raycast = () => {};
  return nap;
}
