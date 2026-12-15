import type { schematicLayout } from './schematic-layout';
type Layout = ReturnType<typeof schematicLayout>;
type Row = Layout['rows'][number];
export function symbolOf({ component: c, pins }: Row) {
  if (pins.length !== 2) return '';
  if (c.componentTypeId?.startsWith('battery-')) return 'GB';
  if (c.componentTypeId === 'dc-motor') return 'M';
  if (c.componentTypeId === 'signal-generator') return 'G';

  if (c.componentTypeId?.startsWith('diode-')) return 'VD';
  if (c.kind === 'resistor') return 'R';
  if (c.componentTypeId?.startsWith('capacitor')) return 'C';
  if (c.kind === 'led' && pins.some((p) => p.pin === 'anode')) return 'HL';
  if (c.kind === 'button' && pins[0]!.pin.slice(0, 4) !== pins[1]!.pin.slice(0, 4)) return 'SB';
  if (c.componentTypeId === 'switch-spst') return 'SA';
  if (c.kind === 'piezo') return 'BQ';
  return '';
}
export function branches(rows: Layout['rows']) {
  const open = new Set(rows.filter(symbolOf));
  const count = new Map<number, Row[]>();
  for (const r of rows)
    for (const p of r.pins) {
      const at = count.get(p.net.index) ?? [];
      at.push(r);
      count.set(p.net.index, at);
    }
  const continues = (n: number) => {
    const a = count.get(n) ?? [];
    return a.length === 2 && a.every((r) => !!symbolOf(r));
  };
  const paths = [];
  for (const start of [...open].sort(
    (a, b) =>
      Number(a.pins.every((p) => continues(p.net.index))) -
      Number(b.pins.every((p) => continues(p.net.index))),
  )) {
    if (!open.has(start)) continue;
    const lead =
      start.pins.find((p) => !continues(p.net.index)) ??
      start.pins.find((p) => /^(BAT-|ground)$/.test(p.pin)) ??
      start.pins[0]!;
    let net = lead.net.index;
    const path = [];
    let next: Row | undefined = start;
    while (next && open.delete(next)) {
      const row: Row = next;
      const [left, right] =
        row.pins[0]!.net.index === net
          ? [row.pins[0]!, row.pins[1]!]
          : [row.pins[1]!, row.pins[0]!];
      path.push({ row, left, right });
      net = right.net.index;
      next = continues(net) ? count.get(net)?.find((r) => open.has(r)) : undefined;
    }
    paths.push(path);
  }
  return paths;
}
export function CircuitSymbol({
  kind,
  closed,
  vertical,
}: {
  kind: string;
  closed: boolean;
  vertical?: boolean;
}) {
  switch (kind) {
    case 'GB':
      return <path d="M-30 0H-5M-5 -16V16M5 -9V9M5 0H30M-18 -10h8m-4 -4v8" />;
    case 'R':
      return <path d="M-30 0H-17V-7H17V7H-17V0M17 0H30" />;
    case 'C':
      return <path d="M-30 0H-4M-4 -14V14M4 -14V14M4 0H30" />;
    case 'HL':
    case 'VD':
      return (
        <>
          <path d="M-30 0H-11V-12L10 0 -11 12V0M10 -12V12M10 0H30" />
          {kind === 'HL' && <path d="M0 -12l9 -9h-5m5 0v5M9 -12l9 -9h-5m5 0v5" />}
        </>
      );
    case 'SA':
    case 'SB':
      return (
        <>
          <path d="M-30 0H-13M13 0H30" />
          <circle cx="-11" r="2" />
          <circle cx="11" r="2" />
          <path d={closed ? 'M-11 0H11' : 'M-11 0L10 -11'} />
          {kind === 'SB' && <path d="M0 -6V-18m-6 0h12" />}
        </>
      );
    case 'BQ':
      return <path d="M-30 0H-6V-13H6V13H-6V0M6 0H30M-14 -15V15M14 -15V15" />;
    default:
      return (
        <>
          <path d="M-30 0H-16M16 0H30" />
          <circle r="16" />
          {kind === 'M' ? (
            <path transform={vertical ? 'rotate(-90)' : undefined} d="M-7 7V-7L0 3 7 -7V7" />
          ) : (
            <path d="M-12 0Q-6 -15 0 0T12 0" />
          )}
        </>
      );
  }
}

// For one module, walk adjacent electrical branches and connect its pins
// directly. Repeated nodes retain their labels where a wire would cross.
export function moduleDrawing(paths: ReturnType<typeof branches>, module: Row) {
  const pins = new Map(module.pins.map((p) => [p.net.index, p.pin]));
  if (pins.size !== module.pins.length || !pins.size || !paths.length) return null;
  const edges = paths.flat();
  const nodes: { y: number; net: number; pin: string | undefined; dot: boolean }[] = [];
  const parts: { y: number; row: Row; pin: string }[] = [];
  let y = 64;
  const add = (net: number, dot = false) => {
    const pin = pins.get(net);
    pins.delete(net);
    nodes.push({ y, net, pin, dot });
  };
  while (edges.length) {
    let net = edges[0]!.left.net.index;
    add(net);
    for (;;) {
      const i = edges.findIndex((e) => e.left.net.index === net || e.right.net.index === net);
      if (i === -1) break;
      const edge = edges.splice(i, 1)[0]!;
      const forward = edge.left.net.index === net;
      parts.push({ y: y + 46, row: edge.row, pin: forward ? edge.left.pin : edge.right.pin });
      y += 92;
      net = (forward ? edge.right : edge.left).net.index;
      add(net, true);
    }
    y += 44;
  }
  for (const net of [...pins.keys()]) {
    add(net);
    y += 36;
  }
  return { nodes, parts, height: y + 10 };
}
