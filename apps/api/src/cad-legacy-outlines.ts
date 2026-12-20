// Noto's original outlines may cross before triangulation. OCC needs simple
// wires. Split at actual intersections and trace every bounded, filled cell
// using the font's non-zero winding rule. Never decimate or rasterize glyphs.
type XY = [number, number];
type Ring = XY[];
type Glyph = { outline: Ring; holes: Ring[] };
const area = (p: Ring) =>
  p.reduce((s, [x, y], i) => {
    const q = p[(i + 1) % p.length];
    return s + x * q[1] - y * q[0];
  }, 0);
function winding(p: Ring, [x, y]: XY) {
  let n = 0;
  for (let i = 0; i < p.length; i++) {
    const [a, b] = p[i],
      [c, d] = p[(i + 1) % p.length];
    const cross = (c - a) * (y - b) - (d - b) * (x - a);
    if (b <= y && d > y && cross > 0) n++;
    if (b > y && d <= y && cross < 0) n--;
  }
  return n;
}
function ensure(ok: boolean) {
  if (!ok) throw Error('Не удалось разделить контуры надписи.');
}

export function splitLegacyGlyph(glyph: Glyph): Glyph[] {
  const path = glyph.outline,
    n = path.length;
  const points = path.slice();
  const cuts = path.map((_, i) => [
    { t: 0, id: i },
    { t: 1, id: (i + 1) % n },
  ]);
  for (let i = 0; i < n; i++) {
    const [x, y] = path[i],
      [x2, y2] = path[(i + 1) % n],
      dx = x2 - x,
      dy = y2 - y;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [a, b] = path[j],
        [c, d] = path[(j + 1) % n],
        ex = c - a,
        ey = d - b;
      const denominator = dx * ey - dy * ex;
      if (denominator === 0) continue;
      const t = ((a - x) * ey - (b - y) * ex) / denominator;
      const u = ((a - x) * dy - (b - y) * dx) / denominator;
      if (t <= 0 || t >= 1 || u <= 0 || u >= 1) continue;
      ensure(points.length < 3000);
      const id = points.push([x + t * dx, y + t * dy]) - 1;
      cuts[i].push({ id, t });
      cuts[j].push({ id, t: u });
    }
  }
  if (points.length === n) return [glyph];
  const edges = points.map(() => [] as number[]);
  for (const segment of cuts) {
    segment.sort((a, b) => a.t - b.t);
    for (let k = 1; k < segment.length; k++) {
      const a = segment[k - 1].id,
        b = segment[k].id;
      edges[a].push(b);
      edges[b].push(a);
    }
  }
  edges.forEach((list, i) => {
    const [x, y] = points[i];
    const angle = (j: number) => Math.atan2(points[j][1] - y, points[j][0] - x);
    list.sort((a, b) => angle(a) - angle(b));
  });
  const seen = new Set<number>();
  const out: Glyph[] = [];
  const key = (a: number, b: number) => a * points.length + b;
  for (let start = 0; start < edges.length; start++)
    for (const next of edges[start]) {
      if (seen.has(key(start, next))) continue;
      let a = start,
        b = next;
      const ring: Ring = [];
      do {
        ensure(!seen.has(key(a, b)));
        seen.add(key(a, b));
        ring.push(points[a]);
        const neighbors = edges[b];
        const c = neighbors[(neighbors.indexOf(a) + neighbors.length - 1) % neighbors.length];
        a = b;
        b = c;
      } while (a !== start || b !== next);
      if (area(ring) <= 0) continue;
      const [x, y] = ring[0],
        [u, v] = ring[1];
      const left: XY = [(x + u) / 2 - (v - y) * 1e-7, (y + v) / 2 + (u - x) * 1e-7];
      if (winding(path, left)) out.push({ outline: ring, holes: [] });
    }
  ensure(out.length > 0);
  for (const hole of glyph.holes) {
    const owners = out.filter((g) => winding(g.outline, hole[0]));
    ensure(owners.length === 1);
    owners[0].holes.push(hole);
  }
  return out;
}
