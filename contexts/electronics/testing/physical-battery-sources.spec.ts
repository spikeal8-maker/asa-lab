import { expect, it } from 'vitest';
import type { ElectronicsDocument, SchematicComponent } from '../domain/document.js';
import { analyseCircuit } from '../domain/simulation.js';
type SourceCase = readonly [type: string, volts: number, resistance: number, load: number];
const cases: readonly SourceCase[] = [
  ['battery-3v', 3, 13, 75],
  ['battery-9v', 9, 1.7, 1],
  ...[1, 2, 3, 4, 6, 8].map((n) => ['battery-holder-aa-' + n, n * 1.5, n * 0.225, 1] as const),
] as const;
function series(types: readonly SourceCase[], load: number): ElectronicsDocument {
  const cells = types.map(([componentTypeId, value], index) => ({
    id: 'cell' + index,
    kind: 'source' as const,
    componentTypeId,
    value,
    pinIds: componentTypeId.includes('aa') ? ['BAT+', 'BAT-'] : ['positive', 'negative'],
    position: { x: 0, y: index * 100 },
  }));
  const resistor: SchematicComponent = {
    id: 'load',
    kind: 'resistor',
    value: load,
    position: { x: 100, y: 100 },
    stateProperties: { powerRatingWatt: 100 },
  };
  const loop = [...cells, { ...resistor, pinIds: ['b', 'a'] }];
  return {
    schemaVersion: 4,
    viewport: { x: 0, y: 0, zoom: 1 },
    simulation: { maxIterations: 24, running: false },
    components: [...cells, resistor],
    connections: loop.map((c, i) => {
      const next = loop[(i + 1) % loop.length]!;
      return {
        id: 'wire' + i,
        from: { componentId: c.id, terminal: c.pinIds[0]! },
        to: { componentId: next.id, terminal: next.pinIds[1]! },
      };
    }),
  };
}
it.each(cases)(
  'models voltage loss and continued current in overloaded %s',
  (type, volts, resistance, load) => {
    const doc = series([[type, volts, resistance, load]], load);
    const a = analyseCircuit(doc, { simulationTimeMs: 3000 });
    expect(a.status).toBe('solved');
    expect(a.quality.passed).toBe(true);
    const pack = a.components.find((c) => c.componentId === 'cell0')!;
    expect(pack.current).toBeCloseTo(volts / (resistance + load), 7);
    expect(pack.voltageDrop).toBeCloseTo(pack.current * load, 7);
    expect(pack.internalPower).toBeCloseTo(pack.current ** 2 * resistance, 6);
    expect(pack.deviceHealth).toBe('warning');
    expect(a.diagnostics.map((c) => c.code)).toEqual(['source_overload']);
    if (type !== 'battery-3v') expect(pack.temperatureCelsius).toBeGreaterThan(25);
  },
);
it('reports a direct AA short once and keeps the internal loss and heating active', () => {
  const holder = cases.find(([id]) => id === 'battery-holder-aa-2')!;
  const doc = series([holder], 1);
  const result = analyseCircuit(
    {
      ...doc,
      components: [doc.components[0]!],
      connections: [
        {
          id: 'short',
          from: { componentId: 'cell0', terminal: 'BAT+' },
          to: { componentId: 'cell0', terminal: 'BAT-' },
        },
      ],
    },
    { simulationTimeMs: 3000 },
  );
  expect(result.diagnostics.filter((d) => d.code === 'short_circuit')).toHaveLength(1);
  expect(result.diagnostics.map((d) => d.code)).toContain('source_overload');
  const pack = result.components[0]!;
  expect(pack.sourceOperatingMode).toBe('delivering');
  expect(pack.current).toBeCloseTo(3 / 0.45, 6);
  expect(pack.internalPower).toBeCloseTo(20, 6);
  expect(pack.temperatureCelsius).toBeGreaterThan(25);
  expect(pack.deviceHealth).toBe('warning');
});
it('adds the voltage and internal resistance of a 2+3 AA series chain', () => {
  const holders = cases.filter(([id]) => id.endsWith('aa-2') || id.endsWith('aa-3'));
  const a = analyseCircuit(series(holders, 10), { simulationTimeMs: 2500 });
  expect(a.quality.passed).toBe(true);
  for (const component of a.components)
    expect(Math.abs(component.current)).toBeCloseTo(7.5 / (10 + 5 * 0.225), 7);
});
