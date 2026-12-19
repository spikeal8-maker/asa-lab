import { expect, it } from 'vitest';
import { analyseCircuit } from '../domain/simulation.js';
import type { SchematicComponent, ElectronicsDocument, Terminal } from '../domain/document.js';
function fetCircuit(gate: number, load: number, k: number, sourceR = 0) {
  const part = (id: string, kind: SchematicComponent['kind'], value: number) => ({
    id,
    kind,
    value,
    position: { x: 0, y: 0 },
  });
  const components: SchematicComponent[] = [
    part('power', 'source', 5),
    part('bias', 'source', gate),
    part('load', 'resistor', load),
    {
      ...part('fet', 'transistor', 100),
      componentTypeId: 'transistor-fet',
      pinIds: ['gate', 'source', 'drain'],
      stateProperties: { transistorType: 'fet', thresholdVoltage: 2, transconductanceFactor: k },
    },
  ];
  const links: [string, Terminal, string, Terminal][] = [
    ['power', 'a', 'load', 'a'],
    ['load', 'b', 'fet', 'drain'],
    ['bias', 'b', 'power', 'b'],
    ['bias', 'a', 'fet', 'gate'],
  ];
  if (sourceR) {
    components.push(part('rs', 'resistor', sourceR));
    links.push(['fet', 'source', 'rs', 'a'], ['rs', 'b', 'power', 'b']);
  } else links.push(['fet', 'source', 'power', 'b']);
  const document: ElectronicsDocument = {
    schemaVersion: 4,
    components,
    connections: links.map(([a, p, b, q], i) => ({
      id: 'w' + i,
      from: { componentId: a, terminal: p },
      to: { componentId: b, terminal: q },
    })),
    simulation: { running: false, maxIterations: 24 },
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  return document;
}
it.each([
  [2, 10000, 0.05, 0, 0],
  [2.04, 100000, 0.001, 0, 0.0000016],
  [2.01, 100000, 0.01, 0, 0.000001],
  [3, 1000, 0.05, 0, 5 / 1020],
  [3, 100, 0.05, 200, 0.00364921894],
] as const)(
  'matches drain and load currents at %s V with %s ohms, k=%s and Rs=%s',
  (gate, load, k, sourceR, expected) => {
    const a = analyseCircuit(fetCircuit(gate, load, k, sourceR));
    expect(a.status).toBe('solved');
    expect(a.quality.passed).toBe(true);
    expect(a.components.find((c) => c.componentId === 'load')?.current).toBeCloseTo(expected, 9);
    expect(a.components.find((c) => c.componentId === 'fet')?.collectorCurrent).toBeCloseTo(
      expected,
      9,
    );
  },
);
it('does not inject drain current through an open gate', () => {
  const d = fetCircuit(5, 100000, 0.01);
  const a = analyseCircuit({
    ...d,
    connections: d.connections.filter((w) => w.to.terminal !== 'gate'),
  });
  expect(a.status).toBe('solved');
  expect(a.components.find((c) => c.componentId === 'fet')?.operatingRegion).toBe('cutoff');
  expect(a.components.find((c) => c.componentId === 'load')?.current).toBeCloseTo(0, 9);
});

it('keeps the reverse drain sign in KCL and uses magnitude for overload', () => {
  const d = fetCircuit(5, 0.1, 0.05);
  const a = analyseCircuit({
    ...d,
    components: d.components.map((c) =>
      c.id === 'fet'
        ? { ...c, stateProperties: { ...c.stateProperties, maxDrainCurrent: 0.5 } }
        : c,
    ),
    connections: d.connections.map((w) => ({
      ...w,
      from: w.from.componentId === 'power' ? { ...w.from, terminal: 'b' } : w.from,
      to: w.to.componentId === 'power' ? { ...w.to, terminal: 'a' } : w.to,
    })),
  });
  const f = a.components.find((c) => c.componentId === 'fet')!;
  expect(a.status).toBe('solved');
  expect(a.quality.passed).toBe(true);
  expect(f.collectorCurrent).toBeCloseTo(-0.738916256, 7);
  expect(f.currentUtilizationPercent).toBeCloseTo(147.78, 2);
  expect(a.diagnostics).toContainEqual(
    expect.objectContaining({
      code: 'transistor_overcurrent',
      message: expect.stringContaining('738.9'),
    }),
  );
});
