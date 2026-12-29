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
  if (c.componentTypeId === 'electrolytic-capacitor' || c.componentTypeId?.startsWith('capacitor'))
    return 'C';
  if (c.kind === 'led' && pins.some((p) => p.pin === 'anode')) return 'HL';
  if (c.kind === 'button' && pins[0]!.pin.slice(0, 4) !== pins[1]!.pin.slice(0, 4)) return 'SB';
  if (c.componentTypeId === 'switch-spst') return 'SA';
  if (c.componentTypeId === 'piezo-passive-buzzer') return 'HA';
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
// The symbol uses the two branch ends at x = ±30. Keep lettering upright
// independently of which terminal the layout visits first.
export function CircuitSymbol({
  kind,
  closed,
  vertical,
  leadingPin,
  electrolytic,
  lit,
}: {
  kind: string;
  closed: boolean;
  vertical?: boolean;
  leadingPin?: string;
  electrolytic?: boolean;
  lit?: boolean;
}) {
  const reverse =
    kind === 'G'
      ? leadingPin === 'signal'
      : /^(BAT-|negative|ground|cathode|minus|K|-)$/.test(leadingPin ?? '');
  const orient = vertical
    ? reverse
      ? 'rotate(-90)'
      : 'rotate(90)'
    : reverse
      ? 'scale(-1 1)'
      : undefined;
  const upright = vertical ? (reverse ? 'rotate(90)' : 'rotate(-90)') : orient;
  return (
    <g transform={orient} data-symbol={kind}>
      {symbolPaths(kind, closed, upright, electrolytic, lit)}
    </g>
  );
}

function symbolPaths(
  kind: string,
  closed: boolean,
  upright?: string,
  electrolytic?: boolean,
  lit?: boolean,
) {
  switch (kind) {
    case 'GB':
      return (
        <>
          <path d="M-30 0H-4M-4 -16V16M4 0H30M-18 -10h8m-4 -4v8" />
          <path strokeWidth="4" d="M4 -8V8" />
        </>
      );
    case 'R':
      return <path d="M-30 0H-17V-7H17V7H-17V0M17 0H30" />;
    case 'C':
      // ГОСТ 2.728-74, table 4. The positive foil is drawn as a hollow plate.
      return electrolytic ? (
        <path d="M-30 0H-8M-8 -14H-3V14H-8ZM4 -14V14M4 0H30M-21 -10h8m-4 -4v8" />
      ) : (
        <path d="M-30 0H-4M-4 -14V14M4 -14V14M4 0H30" />
      );
    case 'HL':
    case 'VD':
      // ГОСТ 2.730-73, table 5. ASA also encloses the indicator in a circle.
      return (
        <>
          {kind === 'HL' && (
            <>
              <circle r="15" fill={lit ? '#ffb5a8' : 'none'} />
              <path d="M5 -17L12 -24M8 -24H12V-20M15 -11L22 -18M18 -18H22V-14" />
            </>
          )}
          <path d="M-30 0H-8M-8 -9L8 0 -8 9ZM8 -9V9M8 0H30" />
        </>
      );
    case 'SA':
    case 'SB':
      // ГОСТ 2.755-87, table 3 and 2.721-74, table 6, 13е.
      return (
        <>
          <path d="M-30 0H-12M12 0H30M9 -3L15 3M9 3L15 -3" />
          <path d={closed ? 'M-12 0H12' : 'M-12 0L12 -12'} />
          {kind === 'SB' && (
            <g transform={closed ? 'translate(0 6)' : undefined}>
              <path d="M-8 -17V-21H8V-17" />
              <path d="M0 -21V-6" strokeDasharray="3 3" />
            </g>
          )}
        </>
      );
    case 'BQ':
      // ГОСТ 2.736-68, table 1. Each lead stops at its electrode.
      return <path d="M-30 0H-10M-10 -12V12M-4 -12H4V12H-4ZM10 -12V12M10 0H30" />;
    case 'HA':
      // ГОСТ 2.741-68, table 4, item 4. The two leads meet the arc.
      return <path d="M-15 -21H15A15 15 0 0 1 -15 -21ZM-30 0H-9V-9M9 -9V0H30" />;
    case 'M':
      // ГОСТ 2.722-68, table 1, items 12 and 13. Brushed DC motor.
      return (
        <>
          <path d="M-30 0H-21M-21 -3H-15V3H-21ZM15 -3H21V3H15ZM21 0H30" />
          <circle r="15" />
          <path transform={upright} d="M-6 4V-8L0 1 6 -8V4M-6 8H6" />
        </>
      );
    case 'G':
      // ГОСТ 2.737-68, table 1. Route the simulator's additional COM lead below.
      return (
        <>
          <path d="M-30 0H-21V20H0V13M-13 -13H13V13H-13ZM13 0H30" />
          <path transform={upright} d="M6 -5A7 8 0 1 0 6 5V0H0" />
        </>
      );
    default:
      return null;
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
