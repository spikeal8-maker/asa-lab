import type { SchematicDocument } from '../api';

// Collapse only permanent connections. Switches and loads keep their distinct pins.
export function schematicLayout(doc: SchematicDocument) {
  const parent = new Map<string, string>();
  const key = (id: string, pin: string) => JSON.stringify([id, pin]);
  function root(id: string) {
    let top = id;
    while (parent.has(top)) top = parent.get(top)!;
    while (id !== top) {
      const next = parent.get(id)!;
      parent.set(id, top);
      id = next;
    }
    return top;
  }
  function join(a: string, b: string) {
    const x = root(a),
      y = root(b);
    if (x !== y) parent.set(y, x);
  }
  const used = new Set<string>();
  const colors = new Map<string, string>();
  for (const c of doc.components) {
    for (const [a, b] of c.internalConnections ?? []) join(key(c.id, a), key(c.id, b));
    for (const [pin, hole] of Object.entries(c.holeBindings ?? {})) {
      if (!hole) continue;
      const id = key(c.id, pin);
      used.add(id);
      join(id, key(hole.breadboardComponentId, hole.holeId));
    }
  }
  for (const w of doc.connections) {
    const a = key(w.from.componentId, w.from.terminal),
      b = key(w.to.componentId, w.to.terminal);
    used.add(a);
    used.add(b);
    join(a, b);
  }
  const nets = new Map<string, { index: number; color: string; ys: number[] }>();
  for (const w of doc.connections)
    if (w.color) colors.set(root(key(w.from.componentId, w.from.terminal)), w.color);
  const points = new Map<string, string[]>();
  for (const id of used) {
    const [component, pin] = JSON.parse(id) as [string, string];
    const pins = points.get(component) ?? [];
    pins.push(pin);
    points.set(component, pins);
  }
  let y = 52;
  const rows = doc.components
    .filter((c) => c.kind !== 'wire' && c.kind !== 'breadboard')
    .map((component) => {
      const top = y;
      const pins = (points.get(component.id) ?? []).map((pin, i) => {
        const id = root(key(component.id, pin));
        const net = nets.get(id) ?? {
          index: nets.size,
          color: colors.get(id) ?? '#167779',
          ys: [] as number[],
        };
        const py = top + 22 + i * 27;
        net.ys.push(py);
        nets.set(id, net);
        return { pin, y: py, net };
      });
      const height = Math.max(76, pins.length * 27 + 17);
      y += height + 18;
      return { component, top, pins, height };
    });
  return {
    rows,
    nets: Array.from(nets.values()),
    width: 310 + Math.max(1, nets.size) * 36,
    height: y + 12,
  };
}
