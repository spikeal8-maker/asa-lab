import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { createWireLayout } from '../wire-layout';
import type { SchematicDocument } from '../../api';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';

beforeAll(() => {
  configureProductionLibrary(
    JSON.parse(
      readFileSync(
        resolve('apps/web/public/assets/electronics/component-database/catalog.json'),
        'utf8',
      ),
    ) as OwnerCatalogManifest,
  );
});
const blank: SchematicDocument = {
  schemaVersion: 4,
  components: [],
  connections: [],
  simulation: { running: false, maxIterations: 24 },
  viewport: { x: 0, y: 0, zoom: 1 },
};

function circuit(): SchematicDocument {
  return {
    ...blank,
    components: [
      {
        id: 'pot',
        kind: 'potentiometer',
        value: 1000,
        position: { x: 40, y: 35 },
        wiperPosition: 0.25,
      },
      { id: 'res', kind: 'resistor', value: 1000, position: { x: 300, y: 120 } },
    ],
    connections: [
      {
        id: 'w',
        from: { componentId: 'pot', terminal: 'wiper' },
        to: { componentId: 'res', terminal: 'a' },
      },
    ],
  };
}

it('reuses only unchanged physical wires across live readings', () => {
  const layout = createWireLayout();
  const initial = circuit();
  const wires = layout(initial, undefined, null, null);
  expect(wires).toHaveLength(1);
  const turn = {
    ...initial,
    components: initial.components.map((c) => (c.id === 'pot' ? { ...c, wiperPosition: 0.9 } : c)),
  };
  expect(layout(turn, undefined, null, null)).toBe(wires);
  const moved = {
    ...turn,
    components: turn.components.map((c) =>
      c.id === 'res' ? { ...c, position: { x: 350, y: 40 } } : c,
    ),
  };
  expect(layout(moved, undefined, null, null)[0]?.path).not.toBe(wires[0]?.path);
  const mirrored = {
    ...initial,
    components: initial.components.map((c) => ({ ...c, stateProperties: { mirrorY: true } })),
  };
  expect(layout(mirrored, undefined, null, null)[0]?.path).not.toBe(wires[0]?.path);
  const recolor = {
    ...initial,
    connections: initial.connections.map((w) => ({ ...w, color: '#1683dc' })),
  };
  expect(layout(recolor, undefined, null, null)[0]?.wire.color).toBe('#1683dc');
  expect(layout({ ...initial, components: [] }, undefined, null, null)).toEqual([]);
});
it('keeps reconnection previews separate from saved wire paths and selection', () => {
  const layout = createWireLayout(),
    doc = circuit(),
    preview = { x: 123, y: 66 };
  const saved = layout(doc, 'w', null, null);
  expect(saved[0]?.selected).toBe(true);
  expect(layout(doc, 'w', 'to', preview)[0]?.points.at(-1)).toEqual(preview);
  expect(layout(doc, 'w', 'from', preview)[0]?.points[0]).toEqual(preview);
  expect(layout(doc, 'w', null, null)).toBe(saved);
  expect(layout(doc, undefined, null, null)[0]?.selected).toBe(false);
});
