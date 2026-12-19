import { driveDocument } from './drive-fixtures';
import { addComponentToDocument, terminalPositionInDocument } from '../workbench-document';

// Reproduce the electrical connections of circuit 149, including the reversed
// upper TT leads and the common supply daisy-chained on opposite switch pins.
export function dualSwitchDrive(mask = 0) {
  let doc = driveDocument({
    supply: ['battery-holder-aa-4'],
    controls: 'jumper',
    motors: ['gearmotor', 'gearmotor'],
    mask: 0,
  });
  const wire = (a: string, p: string, b: string, q: string, color = '#bb301d') => {
    doc = {
      ...doc,
      connections: [
        ...doc.connections,
        {
          id: 'wire-' + doc.connections.length,
          from: { componentId: a, terminal: p },
          to: { componentId: b, terminal: q },
          color,
        },
      ],
    };
  };
  doc = {
    ...doc,
    connections: doc.connections.map((w) =>
      w.to.componentId === 'm0'
        ? {
            ...w,
            to: { ...w.to, terminal: w.to.terminal === 'positive' ? 'negative' : 'positive' },
          }
        : w,
    ),
  };
  const feed = (i: number) => (i === 1 ? 'common' : 'throw-left');
  for (let i = 1; i <= 4; i++) {
    const part = addComponentToDocument(doc, 'switch-spst', { x: 590, y: 420 + 54 * i }, 'sw' + i);
    doc = part.document;
    const closed = !!(mask & (1 << (i - 1)));
    Object.assign(part.component, {
      state: !closed,
      rotation: 270,
      stateProperties: { contactState: closed ? 'closed' : 'open' },
    });
    wire(
      'sw' + i,
      i === 1 ? 'throw-left' : 'common',
      'driver',
      'IN' + i,
      i < 3 ? '#bc7200' : '#007693',
    );
    if (i > 1) wire('sw' + i, feed(i), 'sw' + (i - 1), feed(i - 1));
  }
  wire('sw1', 'common', 'driver', '+5V');
  const places: Record<string, number[]> = {
    driver: [635, 337, 0],
    s0: [95, 150, 90],
    m0: [635, 72, 270],
    m1: [650, 616, 90],
    sw1: [490, 429, 270],
    sw2: [490, 496, 270],
    sw3: [490, 550, 270],
    sw4: [490, 604, 270],
  };
  for (const c of doc.components) {
    const [x, y, rotation] = places[c.id]!;
    Object.assign(c, { position: { x, y }, rotation });
    if (c.id === 's0') c.stateProperties = { ...c.stateProperties, mirrorX: true };
  }
  // Compact orthogonal routes, with the red bus on the left of the four handles.
  const point = (id: string, pin: string) =>
    terminalPositionInDocument(
      doc,
      doc.components.find((c) => c.id === id)!,
      pin,
    )!;
  const axis = (x: number, y: number) => ({ x, y });
  doc.connections = doc.connections.map((w, i) => {
    const a = point(w.from.componentId, w.from.terminal);
    const b = point(w.to.componentId, w.to.terminal);
    const x = (h: number) => [axis(h, a.y), axis(h, b.y)];
    const y = (v: number) => [axis(a.x, v), axis(b.x, v)];
    const turns = [
      x(432),
      x(461),
      y(275),
      y(306),
      y(618),
      y(578),
      x(538),
      x(553),
      [axis(a.x, 540), axis(450, 540), axis(450, 416), axis(b.x, 416)],
      x(579),
      [axis(a.x, 594), axis(450, 594), axis(450, 540), axis(b.x, 540)],
      x(605),
      [axis(a.x, 648), axis(450, 648), axis(450, 594), axis(b.x, 594)],
      [axis(a.x, b.y)],
    ];
    const color = ['#243548', '#c72d25', '#222f42', '#c72d25', '#c72d25', '#222f42'][i] ?? w.color;
    return { ...w, color, vertices: turns[i]! };
  });
  return doc;
}
