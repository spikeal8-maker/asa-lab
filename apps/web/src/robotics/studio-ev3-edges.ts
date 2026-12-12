import { BufferAttribute, BufferGeometry, Triangle, Vector3 } from 'three';

// EV3 coordinates are metres. Three 17-bit signed grid coordinates fit exactly
// in a Number. Keep larger replacement geometries collision-free as well.
function pointKey(x: number, y: number, z: number, precision: number) {
  const a = Math.round(x * precision);
  const b = Math.round(y * precision);
  const c = Math.round(z * precision);
  return Math.max(Math.abs(a), Math.abs(b), Math.abs(c)) < 65536
    ? a + 131072 * (b + 131072 * c)
    : [a, b, c].join(',');
}

/**
 * Extract the same 37° creases and open borders as Three's EdgesGeometry.
 * Only used for the packaged EV3. The asset repeats positions at material and
 * normal seams. Weld them for adjacency, but colour at the finer original grid.
 * An edge is its offset in the triangle index stream, so no per-edge objects or
 * face-normal clones are needed. Each adjacency list is short in this mesh.
 */
export async function ev3Outlines(
  geometry: BufferGeometry,
  color: { r: number; g: number; b: number },
  checkpoint: () => Promise<void>,
) {
  const position = geometry.getAttribute('position');
  const colors = geometry.getAttribute('color');
  const index = geometry.getIndex();
  const vertices = position.count;
  const count = index?.count ?? vertices;
  const weld = new Map<number | string, number>();
  const darkKeys = new Set<number | string>();
  const ids = new Uint32Array(vertices);
  const dark = new Uint8Array(vertices);
  for (let i = 0; i < vertices; i++) {
    if (i % 4096 === 0) await checkpoint();
    const x = position.getX(i),
      y = position.getY(i),
      z = position.getZ(i);
    const key = pointKey(x, y, z, 1e4);
    let id = weld.get(key);
    if (id === undefined) {
      id = i;
      weld.set(key, i);
    }
    ids[i] = id;
    if (!colors) continue;
    const r = colors.getX(i),
      g = colors.getY(i),
      b = colors.getZ(i);
    const lightest = Math.max(r, g, b);
    if (lightest > 0.065 || lightest - Math.min(r, g, b) > 0.03) continue;
    colors.setXYZ(i, color.r, color.g, color.b);
    darkKeys.add(pointKey(x, y, z, 1e5));
  }
  if (colors) colors.needsUpdate = true;
  if (darkKeys.size) {
    for (let i = 0; i < vertices; i++) {
      if (i % 4096 === 0) await checkpoint();
      if (darkKeys.has(pointKey(position.getX(i), position.getY(i), position.getZ(i), 1e5)))
        dark[i] = 1;
    }
  }

  const source = (i: number) => (index ? index.getX(i) : i);
  const next = (i: number) => (i % 3 === 2 ? i - 2 : i + 1);
  const first = new Int32Array(vertices).fill(-1);
  const previous = new Int32Array(count);
  const end = new Uint32Array(count);
  const state = new Uint8Array(count); // 0 ignored, 1 open, 2 paired
  const normals = new Float64Array(count);
  const visible = new Uint32Array(count);
  let length = 0;
  const threshold = Math.cos((37 * Math.PI) / 180);
  const triangle = new Triangle();
  const normal = new Vector3();
  function find(from: number, to: number) {
    for (let e = first[from]!; e !== -1; e = previous[e]!) if (end[e] === to) return e;
    return -1;
  }
  for (let face = 0; face < count; face += 3) {
    if (face % 12288 === 0) await checkpoint();
    const a = source(face),
      b = source(face + 1),
      c = source(face + 2);
    if (ids[a] === ids[b] || ids[b] === ids[c] || ids[c] === ids[a]) continue;
    triangle.a.fromBufferAttribute(position, a);
    triangle.b.fromBufferAttribute(position, b);
    triangle.c.fromBufferAttribute(position, c);
    triangle.getNormal(normal).toArray(normals, face);
    for (let e = face; e < face + 3; e++) {
      const from = ids[source(e)]!,
        to = ids[source(next(e))]!;
      const other = find(to, from);
      if (other !== -1 && state[other] === 1) {
        const offset = other - (other % 3);
        const dot =
          normal.x * normals[offset]! +
          normal.y * normals[offset + 1]! +
          normal.z * normals[offset + 2]!;
        if (dot <= threshold) visible[length++] = e;
        state[other] = 2;
      } else if (find(from, to) === -1) {
        previous[e] = first[from]!;
        first[from] = e;
        end[e] = to;
        state[e] = 1;
      }
    }
  }
  // Match the source order for transparent lines, including unpaired borders.
  for (let e = 0; e < count; e++) if (state[e] === 1) visible[length++] = e;
  let nDark = 0;
  for (let i = 0; i < length; i++) {
    const e = visible[i]!;
    if (dark[source(e)] && dark[source(next(e))]) nDark++;
  }
  const IndexArray = vertices <= 65535 ? Uint16Array : Uint32Array;
  const lightIndices = new IndexArray(2 * (length - nDark));
  const darkIndices = new IndexArray(2 * nDark);
  let darkAt = 0,
    lightAt = 0;
  for (let i = 0; i < length; i++) {
    if (i % 8192 === 0) await checkpoint();
    const e = visible[i]!;
    const a = source(e),
      b = source(next(e));
    if (dark[a] && dark[b]) {
      darkIndices[darkAt++] = a;
      darkIndices[darkAt++] = b;
    } else {
      lightIndices[lightAt++] = a;
      lightIndices[lightAt++] = b;
    }
  }
  // The GPU can use the mesh's immutable vertex positions for both line sets.
  function lines(indices: Uint16Array | Uint32Array) {
    const result = new BufferGeometry();
    result.setAttribute('position', position);
    result.setIndex(new BufferAttribute(indices, 1));
    return result;
  }
  return { light: lines(lightIndices), dark: lines(darkIndices) };
}
