/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';
import { assemblies, buildAssembly } from '../assemblies';
import { branches, moduleDrawing, symbolOf } from '../circuit-symbols';
import { schematicLayout } from '../schematic-layout';
import { instrumentSweep, samplePath } from '../ScopeSamples';
beforeAll(() =>
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ) as OwnerCatalogManifest,
  ),
);
function example(id: string) {
  return buildAssembly(
    {
      schemaVersion: 4,
      components: [],
      connections: [],
      simulation: { running: false, maxIterations: 24 },
      viewport: { x: 0, y: 0, zoom: 1 },
    },
    assemblies.find((a) => a.id === id)!,
  );
}
it.each(['sine', 'triangle', 'square'])('uses solved samples for %s', (id) => {
  const doc = example(id);
  const sweep = instrumentSweep(doc, 'scope', 1);
  expect(sweep?.frequency).toBe(100);
  expect(sweep?.d.split('L')).toHaveLength(161);
  expect(
    instrumentSweep({ ...doc, connections: doc.connections.slice(1) }, 'scope', 1),
  ).toBeUndefined();
});
it('does not extrapolate between isolated measurements', () => {
  expect(samplePath(new Map([[0, 1]]), 10000, 20000, 1)).toBe('M60 216h0.1 M261 216h0.1');
  expect(samplePath(new Map(), 10000, 20000, 1)).toBe('');
});
it('keeps battery, resistance and anode in a single closed loop', () => {
  const paths = branches(schematicLayout(example('light')).rows);
  expect(paths).toHaveLength(1);
  expect(paths[0]!.map((e) => symbolOf(e.row))).toEqual(['GB', 'R', 'HL']);
  expect(paths[0]![0]!.left.net).toBe(paths[0]![2]!.right.net);
  expect(paths[0]![2]!.left.pin).toBe('anode');
});
it('keeps every driver pin and component on the drawing', () => {
  const { rows } = schematicLayout(example('reverse'));
  const hub = rows.find((r) => r.component.id === 'driver')!;
  const layout = moduleDrawing(branches(rows), hub)!;
  expect(layout.parts).toHaveLength(rows.length - 1);
  expect(
    layout.nodes
      .filter((n) => n.pin)
      .map((n) => n.pin)
      .sort(),
  ).toEqual(hub.pins.map((p) => p.pin).sort());
});

it('displays the solved sweep with a fixed parallel load but rejects a disconnected lead', () => {
  const recipe = assemblies.find((a) => a.id === 'triangle')!;
  const doc = buildAssembly(
    { ...example('triangle'), components: [], connections: [] },
    {
      ...recipe,
      parts: [...recipe.parts, ['r', 'resistor-axial', 615, 255, { value: 10000 }]],
      wires: [...recipe.wires, ['r', 'lead-1', 'gen', 'signal'], ['gen', 'ground', 'r', 'lead-2']],
    },
  );
  const sweep = instrumentSweep(doc, 'scope', 1);
  expect(sweep?.d.split('L')).toHaveLength(161);
  expect(sweep?.frequency).toBe(100);
  expect(
    instrumentSweep({ ...doc, connections: doc.connections.slice(0, 3) }, 'scope', 1),
  ).toBeUndefined();
  expect(
    instrumentSweep(
      { ...doc, connections: [...doc.connections.slice(0, 3), doc.connections[2]!] },
      'scope',
      1,
    ),
  ).toBeUndefined();
});
