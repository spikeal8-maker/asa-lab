import type { ThreeDNode } from '@asa-lab/three-d';
import { createPrimitiveGeometry, legacyTextContours } from '@asa-lab/three-d/geometry';
import { splitLegacyGlyph } from './cad-legacy-outlines.js';

export class UnsupportedLegacyModel extends Error {}
export function unsupported(message: string): never {
  throw new UnsupportedLegacyModel(message);
}

type XY = [number, number];
type Vertex = { x: number; y: number };
export function legacyText(node: ThreeDNode, mirror: boolean) {
  const { font, text, curveAngle } = node.parameters;
  if (font !== 'sans' || !text.trim() || text.length > 32 || node.bevel || curveAngle)
    unsupported('Не поддерживаются этот шрифт, длина или изгиб исходного текста.');
  // TextGeometry projects font X,Y to legacy X,-Z. That is already CAD X,Y.
  const glyphs = legacyTextContours(text, font);
  const points = glyphs.flatMap((g) => [g.shape, ...g.holes]).flat();
  if (!glyphs.length || glyphs.length > 80 || points.length > 3400)
    unsupported('Слишком сложная надпись.');
  function normalize(axis: 'x' | 'y') {
    const coords = points.map((p) => Math.fround(p[axis]));
    const lo = Math.min(...coords),
      hi = Math.max(...coords);
    if (hi - lo < 1e-4) unsupported('Вырожденная надпись.');
    return (v: number) => Math.fround(Math.fround(Math.fround(v) - (hi + lo) / 2) / (hi - lo));
  }
  const x = normalize('x'),
    y = normalize('y');
  let count = 0;
  function contour(path: Vertex[], outer: boolean) {
    const pts: XY[] = path.map((p) => [x(p.x) * (mirror ? -1 : 1), y(p.y)]);
    const ring = pts.filter(([u, v], i) => {
      const prev = pts[(i + pts.length - 1) % pts.length];
      return u !== prev[0] || v !== prev[1];
    });
    const area = ring.reduce((sum, [u, v], i) => {
      const next = ring[(i + 1) % ring.length];
      return sum + u * next[1] - v * next[0];
    }, 0);
    count += ring.length;
    if (!area || ring.length < 3 || count > 3000)
      unsupported('Контур надписи не подходит для CAD.');
    return area > 0 === outer ? ring : ring.reverse();
  }
  const outlines = glyphs.flatMap((g) => {
    if (g.holes.length > 16) unsupported('В знаке слишком много внутренних контуров.');
    const glyph = { outline: contour(g.shape, true), holes: g.holes.map((h) => contour(h, false)) };
    try {
      return splitLegacyGlyph(glyph);
    } catch {
      return unsupported('Самопересечение в исходной надписи не удалось разрешить.');
    }
  });
  if (outlines.length > 80 || outlines.flatMap((g) => [g.outline, ...g.holes]).flat().length > 3000)
    unsupported('Слишком сложные контуры надписи.');
  return { text, lettering: { font, arc: 0, rounding: 0, family: 'noto' }, outlines };
}

type Mesh = { format: 'obj'; vertices: number[]; indices: number[] };

// A closed, consistently oriented shell is required by CAD. Keep every
// non-degenerate triangle. Shared edges are welded across normals and UV seams.
export function legacyFacets(
  node: ThreeDNode,
  mirror: boolean,
  notes: Set<string>,
  budget: { faces: number },
): Mesh {
  const geometry = createPrimitiveGeometry(node);
  try {
    const coordinates = geometry.getAttribute('position');
    const index = geometry.index;
    const vertices: number[] = [],
      indices: number[] = [];
    const unique = new Map<string, number>();
    const edges = new Map<number, number>();
    const key = (i: number, j: number) => i * 8193 + j;
    const invalid = () => unsupported('Старая сетка не является замкнутой оболочкой.');
    function vertex(i: number) {
      const p = index ? index.getX(i) : i;
      const x = coordinates.getX(p) * (mirror ? -1 : 1),
        y = -coordinates.getZ(p),
        z = coordinates.getY(p);
      const code = [x, y, z].map((n) => Math.round(n * 1e7)).join(',');
      const found = unique.get(code);
      if (found !== undefined) return found;
      const id = vertices.length / 3;
      if (id >= 8192 || ![x, y, z].every(Number.isFinite)) invalid();
      vertices.push(x, y, z);
      unique.set(code, id);
      return id;
    }
    function face(a: number, b: number, c: number) {
      if (a === b || b === c || a === c) return;
      if (++budget.faces > 8192) unsupported('Превышен общий предел CAD в 8192 треугольника.');
      for (const [i, j] of [
        [a, b],
        [b, c],
        [c, a],
      ]) {
        if (edges.has(key(i, j))) invalid();
        edges.set(key(i, j), indices.length / 3);
      }
      indices.push(a, b, c);
    }
    for (let i = 0; i < (index?.count ?? coordinates.count); i += 3)
      face(vertex(i), vertex(i + 1), vertex(i + 2));
    if (node.primitive === 'paraboloid') {
      const rim = [...edges.keys()].filter((k) => !edges.has(key(k % 8193, Math.floor(k / 8193))));
      if (rim.length !== node.sides) invalid();
      const center = vertices.length / 3;
      vertices.push(0, 0, 0.5);
      for (const k of rim) {
        const a = Math.floor(k / 8193),
          b = k % 8193;
        if (Math.abs(vertices[3 * a + 2] - 0.5) > 1e-7) invalid();
        face(b, a, center);
      }
      notes.add('Открытый верх параболоида замкнут плоской гранью по его исходному контуру.');
    }
    let volume = 0;
    const visited = new Set<number>(),
      stack = [0];
    while (stack.length) {
      const f = stack.pop()!;
      if (visited.has(f)) continue;
      visited.add(f);
      const start = 3 * f;
      for (let j = 0; j < 3; j++) {
        const other = edges.get(key(indices[start + ((j + 1) % 3)], indices[start + j]));
        if (other === undefined) return invalid();
        if (!visited.has(other)) stack.push(other);
      }
      const a = indices[start] * 3,
        b = indices[start + 1] * 3,
        c = indices[start + 2] * 3;
      let area2 = 0;
      for (let j = 0; j < 3; j++) {
        const u = (j + 1) % 3,
          v = (j + 2) % 3;
        const cross =
          (vertices[b + u] - vertices[a + u]) * (vertices[c + v] - vertices[a + v]) -
          (vertices[b + v] - vertices[a + v]) * (vertices[c + u] - vertices[a + u]);
        area2 += cross * cross;
        volume += vertices[a + j] * cross;
      }
      if (area2 < 1e-24) invalid();
    }
    if (visited.size * 3 !== indices.length || Math.abs(volume) < 6e-10) invalid();
    if (volume < 0)
      for (let i = 0; i < indices.length; i += 3)
        [indices[i], indices[i + 1]] = [indices[i + 1], indices[i]];
    return { format: 'obj', vertices, indices };
  } finally {
    geometry.dispose();
  }
}
