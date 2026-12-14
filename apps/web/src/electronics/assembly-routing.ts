import type { SchematicComponent } from '../api';
import { catalogEntry, renderedSize } from './component-catalog';
import type { Point } from './workbench-geometry';

type Segment = readonly [Point, Point];
function box(c: SchematicComponent) {
  const entry = catalogEntry(c);
  if (!entry) throw new Error('Нет размеров детали');
  const { width, height } = renderedSize(entry, c.rotation);
  return {
    left: c.position.x - 12,
    top: c.position.y - 12,
    right: c.position.x + width + 12,
    bottom: c.position.y + height + 12,
  };
}
const between = (x: number, a: number, b: number) => x > Math.min(a, b) && x < Math.max(a, b);
const overlap = (a: number, b: number, c: number, d: number) =>
  Math.min(Math.max(a, b), Math.max(c, d)) - Math.max(Math.min(a, b), Math.min(c, d));
function penalty([a, b]: Segment, [c, d]: Segment): number {
  if (a.x === b.x && c.x === d.x) return a.x === c.x && overlap(a.y, b.y, c.y, d.y) > 0 ? 10000 : 0;
  if (a.y === b.y && c.y === d.y) return a.y === c.y && overlap(a.x, b.x, c.x, d.x) > 0 ? 10000 : 0;
  if (a.x === b.x) return between(c.y, a.y, b.y) && between(a.x, c.x, d.x) ? 1500 : 0;
  return between(a.y, c.y, d.y) && between(c.x, a.x, b.x) ? 1500 : 0;
}
// Short, orthogonal candidates through the channels around component bodies.
export function assemblyRouter(parts: readonly SchematicComponent[]) {
  const boxes = parts.map(box);
  const occupied: Segment[] = [];
  function escape(pin: Point, index: number) {
    const r = boxes[index]!;
    const candidates = [
      { x: r.left, y: pin.y },
      { x: r.right, y: pin.y },
      { x: pin.x, y: r.top },
      { x: pin.x, y: r.bottom },
    ];
    const distance = (q: Point) => Math.abs(pin.x - q.x) + Math.abs(pin.y - q.y);
    return candidates.sort((x, y) => distance(x) - distance(y))[0]!;
  }
  return (start: Point, end: Point, from: string, to: string) => {
    const a = escape(
        start,
        parts.findIndex((c) => c.id === from),
      ),
      b = escape(
        end,
        parts.findIndex((c) => c.id === to),
      );
    const choices: Point[][] = [[{ x: a.x, y: b.y }], [{ x: b.x, y: a.y }]];
    for (const x of [(a.x + b.x) / 2, ...boxes.flatMap((r) => [r.left, r.right])])
      choices.push([
        { x, y: a.y },
        { x, y: b.y },
      ]);
    for (const y of [(a.y + b.y) / 2, ...boxes.flatMap((r) => [r.top, r.bottom])])
      choices.push([
        { x: a.x, y },
        { x: b.x, y },
      ]);
    // Opposite-facing pins often require a detour around both bodies. Keep
    // both short exit segments instead of folding a wire back across a part.
    const xs = new Set(boxes.flatMap((r) => [r.left, r.right]));
    const ys = new Set(boxes.flatMap((r) => [r.top, r.bottom]));
    // Reserve separate outer lanes when two leads leave adjacent pins.
    const left = Math.min(...xs),
      right = Math.max(...xs),
      top = Math.min(...ys),
      bottom = Math.max(...ys);
    xs.add(left - 10).add(right + 10);
    ys.add(top - 10).add(bottom + 10);
    for (const x of [left - 10, right + 10])
      choices.push([
        { x, y: a.y },
        { x, y: b.y },
      ]);
    for (const y of [top - 10, bottom + 10])
      choices.push([
        { x: a.x, y },
        { x: b.x, y },
      ]);
    for (const x of xs)
      for (const y of ys) {
        choices.push(
          [
            { x, y: a.y },
            { x, y },
            { x: b.x, y },
          ],
          [
            { x: a.x, y },
            { x, y },
            { x, y: b.y },
          ],
        );
      }
    const options = choices.map((v) => {
      const points = [start, a, ...v, b, end].filter(
        (p, i, ps) => !i || p.x !== ps[i - 1]!.x || p.y !== ps[i - 1]!.y,
      );
      const path = points.filter((p, i, all) => {
        const l = all[i - 1],
          r = all[i + 1];
        if (!l || !r) return true;
        return !(
          (p.x === l.x && p.x === r.x && between(p.y, l.y, r.y)) ||
          (p.y === l.y && p.y === r.y && between(p.x, l.x, r.x))
        );
      });
      const segments = path.slice(1).map((p, i): Segment => [path[i]!, p]);
      let cost = segments.length * 20;
      for (let i = 1; i < path.length - 1; i++) {
        const prev = path[i - 1]!,
          corner = path[i]!,
          next = path[i + 1]!;
        if (
          (prev.x === corner.x && corner.x === next.x) ||
          (prev.y === corner.y && corner.y === next.y)
        )
          cost += 100000;
      }
      for (const s of segments) {
        const [p, q] = s;
        cost += Math.abs(p.x - q.x) + Math.abs(p.y - q.y);
        for (const r of boxes) {
          const through =
            p.x === q.x
              ? between(p.x, r.left, r.right) && overlap(p.y, q.y, r.top, r.bottom) > 0
              : between(p.y, r.top, r.bottom) && overlap(p.x, q.x, r.left, r.right) > 0;
          if (
            through &&
            !(p === start && between(p.x, r.left, r.right) && between(p.y, r.top, r.bottom)) &&
            !(q === end && between(q.x, r.left, r.right) && between(q.y, r.top, r.bottom))
          )
            cost += 50000;
        }
        for (const other of occupied) cost += penalty(s, other);
      }
      return { cost, segments, vertices: path.slice(1, -1) };
    });
    const best = options.sort((l, r) => l.cost - r.cost)[0]!;
    occupied.push(...best.segments);
    return best.vertices;
  };
}
