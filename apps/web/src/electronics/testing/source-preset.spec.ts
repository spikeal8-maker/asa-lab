import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { analyseCircuit, parseElectronicsDocument } from '@asa-lab/electronics';
import { catalogEntry, terminalPosition } from '../component-catalog';
import type { SchematicDocument } from '../../api';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';
import {
  addComponentToDocument,
  selectedLiIonHolder,
  updateSelectionVariant,
  updateSelectionProperties,
} from '../workbench-document';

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
const selected = { kind: 'component' as const, id: 'pack', ids: ['pack'] };

function loaded() {
  const pack = addComponentToDocument(
    blank,
    'battery-holder-aa-4',
    { x: 0, y: 0 },
    'pack',
  ).document;
  const doc = addComponentToDocument(pack, 'resistor-axial', { x: 300, y: 0 }, 'r').document;
  return {
    ...doc,
    components: doc.components.map((c) => (c.id === 'r' ? { ...c, value: 220 } : c)),
    connections: ['BAT+', 'BAT-'].map((terminal, i) => ({
      id: 'w' + i,
      from: { componentId: 'pack', terminal },
      to: { componentId: 'r', terminal: 'lead-' + (i + 1) },
    })),
  };
}

it.each([1, 2])('draws %i individual 18650 sleeves at physical scale without changing AA', (n) => {
  const doc = updateSelectionVariant(loaded(), selected, 'li-ion-18650-' + n)!;
  const pack = doc.components[0]!;
  const entry = catalogEntry(pack)!;
  const aa = catalogEntry('battery-holder-aa-' + n)!;
  expect(entry.physicalSizeMm).toEqual({ width: n === 1 ? 21.5 : 40.8, height: 74.5 });
  expect(aa.physicalSizeMm.height).toBe(60.2);
  expect(aa.asset).not.toEqual(entry.asset);
  expect(catalogEntry({ ...pack })).toBe(entry);
  const svg = decodeURIComponent(entry.asset.split(',')[1]!);
  expect(svg.match(/>18650<\/text>/g)).toHaveLength(n);
  expect(svg.match(/>3,7 В<\/text>/g)).toHaveLength(n);
  expect(svg).not.toContain('7,4');
  expect(svg).not.toContain('AA');
  expect(catalogEntry(loaded().components[0]!)).toBe(catalogEntry('battery-holder-aa-4'));
});

it.each([0, 45, 90, 180, 270] as const)(
  'keeps the two wired contacts in place across AA / 18650 swaps at %i degrees',
  (rotation) => {
    for (const mirrorX of [false, true]) {
      for (const mirrorY of [false, true]) {
        const old = loaded();
        const start = {
          ...old,
          components: old.components.map((part) =>
            part.id === 'pack'
              ? {
                  ...part,
                  rotation,
                  stateProperties: { ...part.stateProperties, mirrorX, mirrorY },
                }
              : part,
          ),
        };
        let doc: SchematicDocument = start;
        for (const variant of ['li-ion-18650-2', 'li-ion-18650-1', 'battery-holder-aa-4']) {
          doc = updateSelectionVariant(doc, selected, variant)!;
          expect(doc.connections).toEqual(old.connections);
          for (const terminal of ['BAT+', 'BAT-']) {
            const original = start.components[0]!;
            const part = doc.components[0]!;
            const before = terminalPosition(original, original.position, terminal, rotation)!;
            const after = terminalPosition(part, part.position, terminal, part.rotation)!;
            expect(after.x).toBeCloseTo(before.x, 7);
            expect(after.y).toBeCloseTo(before.y, 7);
          }
        }
      }
    }
  },
);

it.each([1, 2])('round-trips %i × 18650 with the same wires and real loaded voltage', (n) => {
  const old = loaded();
  const doc = updateSelectionVariant(old, selected, 'li-ion-18650-' + n)!;
  expect(doc.connections).toEqual(old.connections);
  const parsed = parseElectronicsDocument(JSON.parse(JSON.stringify(doc)));
  if (!parsed.ok) throw Error(parsed.message);
  const pack = parsed.document.components[0]!;
  expect(selectedLiIonHolder(pack)?.value).toBeCloseTo(n * 3.7);
  expect(updateSelectionProperties(doc, selected, { aaPackPreset: 'weak' })).toBeNull();
  expect(old.components[0]?.value).toBe(6);
  const result = analyseCircuit(parsed.document, { simulationTimeMs: 1000 });
  expect(result.quality.passed).toBe(true);
  const cell = result.components.find((c) => c.componentId === 'pack')!;
  const amps = (n * 3.7) / (220 + n * 0.05);
  expect(cell.current).toBeCloseTo(amps, 8);
  expect(cell.voltageDrop).toBeCloseTo(amps * 220, 7);
  expect(cell.internalPower).toBeCloseTo(amps ** 2 * n * 0.05, 8);
  // The public observation reports utilization to hundredths of a percent.
  expect(cell.currentUtilizationPercent).toBe(Math.round((amps / 2.55) * 10000) / 100);
  const restored = updateSelectionVariant(doc, selected, 'battery-holder-aa-' + n)!;
  expect(restored.components[0]?.value).toBe(n * 1.5);
  expect(restored.components[0]?.stateProperties).toEqual({ cells: n });
  expect(selectedLiIonHolder(restored.components[0])).toBeUndefined();
  expect(restored.connections).toEqual(old.connections);
});

it('two separate single-cell holders in series equal a two-cell holder under the same load', () => {
  const one = updateSelectionVariant(loaded(), selected, 'li-ion-18650-1')!;
  const two = updateSelectionVariant(loaded(), selected, 'li-ion-18650-2')!;
  const cell = one.components.find((c) => c.id === 'pack')!;
  const series = {
    ...one,
    components: [...one.components, { ...cell, id: 'second' }],
    connections: [
      ...one.connections.map((w) =>
        w.from.terminal === 'BAT-'
          ? { ...w, from: { componentId: 'second', terminal: 'BAT-' } }
          : w,
      ),
      {
        id: 'join',
        from: { componentId: 'pack', terminal: 'BAT-' },
        to: { componentId: 'second', terminal: 'BAT+' },
      },
    ],
  };
  const compare = (doc: SchematicDocument) => {
    const parsed = parseElectronicsDocument(doc);
    if (!parsed.ok) throw Error(parsed.message);
    const result = analyseCircuit(parsed.document, { simulationTimeMs: 1000 });
    expect(result.quality.passed).toBe(true);
    return result.components.find((c) => c.componentId === 'r')!;
  };
  const a = compare(series),
    b = compare(two);
  expect(a.current).toBeCloseTo(7.4 / 220.1, 8);
  expect(a.voltageDrop).toBeCloseTo(b.voltageDrop, 7);
  expect(a.power).toBeCloseTo(b.power!, 7);
});

it.each([1, 2])('uses the %i-cell lithium name for the body, terminals and unnamed parts', (n) => {
  const old = loaded();
  const id = 'li-ion-18650-' + n;
  const expected = n + ' × 18650 · ' + (n === 1 ? '3,7' : '7,4') + ' В';
  const aa = 'battery-holder-aa-' + n;
  for (const custom of [undefined, 'Бортовое питание']) {
    const parts = old.components.map((part) => {
      if (part.id !== 'pack') return part;
      const unnamed = { ...part };
      delete unnamed.name;
      return custom ? { ...unnamed, name: custom } : unnamed;
    });
    const switched = updateSelectionVariant({ ...old, components: parts }, selected, id)!;
    const pack = switched.components[0]!;
    expect(pack.name).toBe(custom);
    expect(catalogEntry(pack)?.label).toBe('Батарейный отсек ' + expected);
    expect(catalogEntry(pack)?.variantLabel).toBe(expected);
    const restored = updateSelectionVariant(switched, selected, aa)!.components[0]!;
    expect(restored.name).toBe(custom);
    expect(catalogEntry(restored)?.label).toBe(catalogEntry(aa)?.label);
  }
});

it('keeps a user name and rejects changing a resistor into a pack', () => {
  const doc = loaded();
  const named = { ...doc, components: doc.components.map((c) => ({ ...c, name: 'Моя деталь' })) };
  expect(updateSelectionVariant(named, selected, 'li-ion-18650-2')!.components[0]?.name).toBe(
    'Моя деталь',
  );
  expect(
    updateSelectionVariant(doc, { ...selected, id: 'r', ids: ['r'] }, 'li-ion-18650-1'),
  ).toBeNull();
});

it('splits the loss between two cells under load and keeps delivering while hot', () => {
  const pair = updateSelectionVariant(loaded(), selected, 'li-ion-18650-2')!;
  const doc = {
    ...pair,
    components: pair.components.map((c) =>
      c.id === 'r' ? { ...c, value: 2, stateProperties: { powerRatingWatt: 100 } } : c,
    ),
  };
  const result = analyseCircuit(doc, { simulationTimeMs: 20_000 });
  const pack = result.components.find((c) => c.componentId === 'pack')!;
  const current = 7.4 / 2.1;
  expect(result.quality.passed).toBe(true);
  expect(pack.current).toBeCloseTo(current, 7);
  expect(pack.voltageSag).toBeCloseTo(current * 0.1, 7);
  expect(pack.temperatureCelsius).toBeCloseTo(
    25 + current ** 2 * 0.05 * 30 * (1 - Math.exp(-20 / 1350)),
    1,
  );
  expect(pack.deviceHealth).toBe('warning');
  expect(result.diagnostics.map((x) => x.code)).toContain('source_overload');
});
